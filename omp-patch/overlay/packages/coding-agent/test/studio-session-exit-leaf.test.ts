import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { SessionManager } from "../src/session/session-manager";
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
