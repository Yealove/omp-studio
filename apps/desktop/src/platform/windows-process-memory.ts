import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { windowsProcessBinary } from "./windows-process.js";

type WorkingSets = ReadonlyMap<number, number>;
const pending = new Map<string, Promise<WorkingSets>>();
const execFileAsync = promisify(execFile);

export interface ResidentMemorySample {
  /** PID → estimated exclusive resident bytes. Missing means unknown, not zero. */
  readonly bytesByPid: ReadonlyMap<number, number>;
  readonly sampled: boolean;
}

const memoryWorker = new URL("data:text/javascript," + encodeURIComponent(`
import { parentPort, workerData } from "node:worker_threads";
import { createRequire } from "node:module";
const { binary, pids } = workerData;
const api = createRequire(binary)(binary);
const rows = [];
for (const pid of pids) {
  const kib = api.privateWorkingSet(pid);
  if (kib !== undefined) rows.push([pid, kib]);
}
parentPort.postMessage(rows);
`));

function nativeSample(pids: readonly number[]): Promise<WorkingSets> {
  return new Promise(resolve => {
    const worker = new Worker(memoryWorker, { name: "studio-memory", execArgv: [],
      workerData: { binary: windowsProcessBinary, pids } });
    worker.once("message", rows => resolve(new Map(rows)));
    worker.once("error", () => resolve(new Map()));
  });
}

export function legacyWorkingSets(pids: readonly number[]): Promise<WorkingSets> {
  const requested = new Set(pids);
  const filter = pids.map(pid => `IDProcess = ${pid}`).join(" OR ");
  // WorkingSetPrivate is resident, unshared physical memory in bytes, not commit.
  const probe = `
$ErrorActionPreference = 'Stop'
try {
  Get-CimInstance -ClassName Win32_PerfRawData_PerfProc_Process -Property IDProcess,WorkingSetPrivate -Filter '${filter}' | ForEach-Object {
    if ($null -ne $_.WorkingSetPrivate) {
      [Console]::WriteLine("$($_.IDProcess)|$($_.WorkingSetPrivate)")
    }
  }
} catch {}`;
  return new Promise<WorkingSets>(resolve => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", probe],
      { windowsHide: true, timeout: 3000, maxBuffer: 32 * 1024, encoding: "utf8" }, (error, stdout) => {
        if (error && !stdout) {
          resolve(new Map());
          return;
        }
        const values = new Map<number, number>();
        // A killed probe may still have reported some processes. Ignore its unfinished line.
        const lines = stdout.split(/\r?\n/u);
        lines.pop();
        for (const line of lines) {
          const match = /^(\d+)\|(\d+)$/u.exec(line);
          if (!match) continue;
          const pid = Number(match[1]);
          if (requested.has(pid)) values.set(pid, Number(match[2]) / 1024);
        }
        resolve(values);
      });
  });
}

async function linuxMemory(pids: readonly number[]): Promise<WorkingSets> {
  const entries = await Promise.all(pids.map(async pid => {
    try {
      const status = await readFile(`/proc/${pid}/status`, "utf8");
      const match = /^VmRSS:\s+(\d+)\s+kB$/mu.exec(status);
      return match === null ? undefined : [pid, Number(match[1]) * 1024] as const;
    } catch {
      return undefined;
    }
  }));
  return new Map(entries.filter((entry): entry is readonly [number, number] => entry !== undefined));
}

async function darwinMemory(pids: readonly number[]): Promise<WorkingSets> {
  const output = await execFileAsync("ps", ["-o", "rss=,pid=", "-p", pids.join(",")],
    { timeout: 3_000, maxBuffer: 64 * 1024 }).then(result => result.stdout, () => "");
  const result = new Map<number, number>();
  for (const line of output.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
    if (match === null) continue;
    const rss = Number(match[1]);
    const pid = Number(match[2]);
    if (pids.includes(pid)) result.set(pid, rss * 1024);
  }
  return result;
}

/** Best-effort exclusive resident bytes for known Runtime process IDs. */
export async function sampleResidentProcessMemory(
  pids: readonly (number | undefined)[],
  platform = process.platform,
): Promise<ResidentMemorySample> {
  const requested = [...new Set(pids.filter((pid): pid is number => Number.isSafeInteger(pid) && pid !== undefined && pid > 0))];
  if (requested.length === 0) return { bytesByPid: new Map(), sampled: false };
  if (platform === "win32") {
    const kib = await windowsPrivateWorkingSets(requested);
    return {
      bytesByPid: new Map([...kib].map(([pid, value]) => [pid, value * 1024] as const)),
      sampled: kib.size > 0,
    };
  }
  const bytesByPid = platform === "linux" ? await linuxMemory(requested)
    : platform === "darwin" ? await darwinMemory(requested)
      : new Map<number, number>();
  return { bytesByPid, sampled: bytesByPid.size > 0 };
}

/** Best-effort private resident working sets in KiB; unavailable PIDs are absent. */
export function windowsPrivateWorkingSets(pids: readonly number[], sample = windowsProcessBinary ? nativeSample : legacyWorkingSets): Promise<WorkingSets> {
  // Only OS PID numbers may enter the PowerShell/WQL expression.
  const requested = [...new Set(pids.filter(pid => Number.isInteger(pid) && pid > 0 && pid <= 0xffff_ffff))]
    .sort((a, b) => a - b);
  if (!requested.length) return Promise.resolve(new Map());
  const key = requested.join(",");
  let result = pending.get(key);
  if (!result) {
    result = sample(requested).finally(() => { pending.delete(key); });
    pending.set(key, result);
  }
  return result;
}
