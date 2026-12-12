import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { SessionManager } from "../src/session/session-manager";
import { resolveSessionLeafId, SESSION_BRANCH_POINT_CUSTOM_TYPE } from "../src/session/session-entries";
import { TempDir } from "@oh-my-pi/pi-utils";

const tempDirs: TempDir[] = [];

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map(dir => dir.remove()));
});

const user = (content: string) => ({ role: "user" as const, content, timestamp: Date.now() });

function createFileSession() {
	const dir = TempDir.createSync("studio-exit-leaf-");
	tempDirs.push(dir);
	const cwd = dir.path();
	const manager = SessionManager.create(cwd, path.join(cwd, "sessions"));
	const sessionFile = manager.getSessionFile();
	if (!sessionFile) throw new Error("Expected a persisted session file path");
	return { manager, sessionFile };
}

type RawEntry = {
	type: string;
	id?: string;
	parentId?: string | null;
	customType?: string;
	activeLeafId?: string | null;
};

function readEntries(file: string): RawEntry[] {
	return fs
		.readFileSync(file, "utf8")
		.split("\n")
		.filter(line => line.trim().length > 0)
		.map(line => JSON.parse(line) as RawEntry);
}

/** Append one conversation entry the way another live process sharing the file would. */
function appendForeignTurn(file: string, parentId: string, id: string, content: string): void {
	const entry = {
		type: "message",
		id,
		parentId,
		timestamp: new Date().toISOString(),
		message: user(content),
	};
	fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

describe("session exit marker and the replay leaf", () => {
	it("does not move the replay leaf onto a stale branch after another writer kept going", async () => {
		const { manager, sessionFile } = createFileSession();
		await manager.ensureOnDisk();
		manager.appendMessage(user("our turn"));
		const ourLeaf = manager.getLeafId();
		if (!ourLeaf) throw new Error("Expected an active leaf");

		// Another runtime appended a newer turn to the same journal; this manager sat idle.
		appendForeignTurn(sessionFile, ourLeaf, "foreign-turn", "the other process kept going");

		manager.appendSessionExit({ reason: "manual", kind: "normal", recordedAt: new Date().toISOString() });
		await manager.close();

		const entries = readEntries(sessionFile);
		expect(entries.find(entry => entry.customType === "session_exit")?.activeLeafId).toBe("foreign-turn");

		const reopened = await SessionManager.open(sessionFile);
		try {
			expect(reopened.getLeafId()).toBe("foreign-turn");
		} finally {
			await reopened.close();
		}
	});

	it("reopens the newest conversation when a stale lifecycle tail trails an older branch", async () => {
		const { manager, sessionFile } = createFileSession();
		await manager.ensureOnDisk();
		manager.appendMessage(user("first turn"));
		const firstLeaf = manager.getLeafId();
		if (!firstLeaf) throw new Error("Expected an active leaf");

		// Another writer moved the conversation on, then an older runtime exited
		// without seeing that turn and wrote its marker as a sibling.
		appendForeignTurn(sessionFile, firstLeaf, "newer-turn", "later turn");
		await manager.close();
		fs.appendFileSync(
			sessionFile,
			`${JSON.stringify({
				type: "custom",
				customType: "session_exit",
				id: "stale-exit",
				parentId: firstLeaf,
				timestamp: new Date().toISOString(),
				data: { reason: "manual" },
			})}\n`,
		);

		const reopened = await SessionManager.open(sessionFile);
		try {
			expect(reopened.getLeafId()).toBe("newer-turn");
			expect(reopened.buildSessionContext().messages.length).toBe(2);
		} finally {
			await reopened.close();
		}
	});

	it("keeps the ordinary exit marker as the leaf when this writer saw the whole journal", async () => {
		const { manager, sessionFile } = createFileSession();
		await manager.ensureOnDisk();
		manager.appendMessage(user("only writer"));
		manager.appendSessionExit({ reason: "dispose", kind: "normal", recordedAt: new Date().toISOString() });
		await manager.close();

		const entries = readEntries(sessionFile);
		const exit = entries.find(entry => entry.customType === "session_exit");
		expect(exit?.activeLeafId).toBeUndefined();
		if (!exit?.id) throw new Error("Expected an exit entry with an id");

		const reopened = await SessionManager.open(sessionFile);
		try {
			expect(reopened.getLeafId()).toBe(exit.id);
		} finally {
			await reopened.close();
		}
	});
});

type TestEntry = Parameters<typeof resolveSessionLeafId>[0][number];

function raw(partial: Record<string, unknown>): TestEntry {
	return { timestamp: new Date().toISOString(), ...partial } as unknown as TestEntry;
}

describe("replay leaf across a stale lifecycle tail", () => {
	const first = raw({ type: "message", id: "m1", parentId: null, message: user("first") });
	const answer = raw({ type: "message", id: "a1", parentId: "m1", message: { role: "assistant", content: "ok" } });
	const newer = raw({ type: "message", id: "m2", parentId: "a1", message: user("later") });
	const exit = (id: string, parentId: string, activeLeafId?: string) =>
		raw({
			type: "custom",
			customType: "session_exit",
			id,
			parentId,
			data: { reason: "manual" },
			...(activeLeafId === undefined ? {} : { activeLeafId }),
		});

	it("follows the newest conversation entry when only a stale exit trails another branch", () => {
		expect(resolveSessionLeafId([first, answer, newer, exit("stale-exit", "m1")])).toBe("m2");
	});

	it("keeps the branch an explicit navigation marker selected", () => {
		const marker = raw({
			type: "custom",
			customType: SESSION_BRANCH_POINT_CUSTOM_TYPE,
			id: "branch-point",
			parentId: "a1",
			data: { targetId: "a1" },
		});
		expect(resolveSessionLeafId([first, answer, newer, marker, exit("stale-exit", "a1")])).not.toBe("m2");
	});

	it("keeps a captured leaf redirect", () => {
		expect(resolveSessionLeafId([first, answer, newer, exit("stale-exit", "a1", "a1")])).toBe("a1");
	});

	it("leaves an ordinary conversation tail alone", () => {
		expect(resolveSessionLeafId([first, answer, newer])).toBe("m2");
	});
});
