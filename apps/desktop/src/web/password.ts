import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { desktopText } from "../desktop-language-shared.js";

const FILE_VERSION = 1;
const MIN_LENGTH = 8;
const MAX_LENGTH = 256;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
/** ~100 ms on a current desktop CPU; stored with the hash so it can be raised later. */
const DEFAULT_PARAMS = { n: 16_384, r: 8, p: 1 } as const;
const MAX_MEM = 64 * 1024 * 1024;
const MAX_RATE_ENTRIES = 1024;

interface StoredPassword {
  version: number;
  salt: string;
  hash: string;
  n: number;
  r: number;
  p: number;
  keylen: number;
  updatedAt: number;
}

interface RateEntry {
  count: number;
  nextAt: number;
}

export class WebPasswordRateLimited extends Error {
  readonly code = "rate_limited";
  constructor(readonly retryAfterMs: number) {
    super(
      desktopText(
        `尝试次数过多，请 ${Math.ceil(retryAfterMs / 1000)} 秒后重试`,
        `Too many attempts; retry in ${Math.ceil(retryAfterMs / 1000)} seconds`,
      ),
    );
  }
}

/** What the Web server needs from the password store. */
export interface WebPasswordGate {
  readonly configured: boolean;
  verify(password: string, source?: string): Promise<boolean>;
}

function derive(password: string, salt: Buffer, stored: Pick<StoredPassword, "n" | "r" | "p" | "keylen">): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      stored.keylen,
      { N: stored.n, r: stored.r, p: stored.p, maxmem: MAX_MEM },
      (error, key) => (error ? reject(error) : resolve(key as Buffer)),
    );
  });
}

/**
 * Persistent Web access password. Only the scrypt hash is stored; plaintext
 * never reaches disk or logs. Attempts are serialized and rate-limited per
 * client address so a LAN device cannot saturate the Host with guesses.
 */
export class WebPasswordStore implements WebPasswordGate {
  #stored: StoredPassword | undefined;
  #loaded = false;
  #rate = new Map<string, RateEntry>();
  #queue: Promise<unknown> = Promise.resolve();
  #pending = 0;

  constructor(readonly path: string) {}

  async load(): Promise<void> {
    if (this.#loaded) return;
    this.#loaded = true;
    try {
      const value = JSON.parse(await readFile(this.path, "utf8")) as StoredPassword;
      if (
        value?.version !== FILE_VERSION ||
        typeof value.salt !== "string" ||
        typeof value.hash !== "string" ||
        !Number.isInteger(value.n) ||
        !Number.isInteger(value.r) ||
        !Number.isInteger(value.p) ||
        !Number.isInteger(value.keylen) ||
        value.n < 1024 ||
        value.n > 2 ** 20 ||
        value.r < 1 ||
        value.r > 32 ||
        value.p < 1 ||
        value.p > 16 ||
        value.keylen < 16 ||
        value.keylen > 128
      )
        return;
      if (
        Buffer.from(value.salt, "base64").length < 8 ||
        Buffer.from(value.hash, "base64").length !== value.keylen
      )
        return;
      this.#stored = value;
    } catch (error) {
      // Missing or unreadable password files fail closed for password login;
      // pairing codes remain available.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.#stored = undefined;
    }
  }

  get configured(): boolean {
    return this.#stored !== undefined;
  }

  async set(password: string | null): Promise<void> {
    const value = password?.normalize("NFC") ?? null;
    if (value !== null && (value.length < MIN_LENGTH || value.length > MAX_LENGTH))
      throw new Error(
        desktopText(
          `访问密码需要 ${MIN_LENGTH}–${MAX_LENGTH} 个字符`,
          `The access password must be ${MIN_LENGTH}–${MAX_LENGTH} characters`,
        ),
      );
    if (value === null) {
      await rm(this.path, { force: true });
      this.#stored = undefined;
      this.#rate.clear();
      return;
    }
    const salt = randomBytes(SALT_BYTES);
    const derived = await derive(value, salt, {
      ...DEFAULT_PARAMS,
      keylen: KEY_BYTES,
    });
    const stored: StoredPassword = {
      version: FILE_VERSION,
      salt: salt.toString("base64"),
      hash: derived.toString("base64"),
      ...{ n: DEFAULT_PARAMS.n, r: DEFAULT_PARAMS.r, p: DEFAULT_PARAMS.p },
      keylen: KEY_BYTES,
      updatedAt: Date.now(),
    };
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${randomBytes(8).toString("hex")}.tmp`;
    await writeFile(temporary, JSON.stringify(stored), { mode: 0o600, flag: "wx" });
    await rename(temporary, this.path);
    this.#stored = stored;
    this.#rate.clear();
  }

  verify(password: string, source = "unknown"): Promise<boolean> {
    if (this.#pending >= 8)
      return Promise.reject(new WebPasswordRateLimited(1_000));
    this.#pending++;
    const run = this.#queue
      .then(() => this.#attempt(password, source))
      .finally(() => {
        this.#pending--;
      });
    this.#queue = run.catch(() => {});
    return run;
  }

  async #attempt(password: string, source: string): Promise<boolean> {
    const stored = this.#stored;
    if (!stored) return false;
    const now = Date.now();
    const entry = this.#rate.get(source);
    if (entry && entry.nextAt > now)
      throw new WebPasswordRateLimited(entry.nextAt - now);
    const normalized = password.normalize("NFC");
    const validLength =
      normalized.length >= 1 && normalized.length <= MAX_LENGTH;
    const candidate = validLength
      ? await derive(normalized, Buffer.from(stored.salt, "base64"), stored)
      : Buffer.alloc(stored.keylen);
    const expected = Buffer.from(stored.hash, "base64");
    const matches =
      validLength &&
      candidate.length === expected.length &&
      timingSafeEqual(candidate, expected);
    if (matches) {
      this.#rate.delete(source);
      return true;
    }
    const count = (entry?.count ?? 0) + 1;
    const delay = Math.min(30_000, 250 * 2 ** Math.min(count, 7));
    this.#rate.set(source, { count, nextAt: now + delay });
    if (this.#rate.size > MAX_RATE_ENTRIES) {
      for (const [key, value] of this.#rate)
        if (value.nextAt <= now || this.#rate.size > MAX_RATE_ENTRIES)
          this.#rate.delete(key);
    }
    return false;
  }
}
