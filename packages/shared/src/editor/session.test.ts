// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import type { FilesAsk, FilesAt, LineEdit } from "../bindings";
import { LIVE_FILE, LONG_FILE, mockEditor, noEditor } from "../data/mock-editor";
import { UNTRUSTED, UNTRUSTED_AGENT } from "../data/mock-changes";
import type { MakeBuffer, TextBuffer } from "./documents";
import { explorerRows } from "./explorer";
import { checkoutFiles, type FileCalls, type Found, StillDeleting } from "./files";
import { applyEdits } from "./lines";
import { createEditorSession, type EditorSession } from "./session";

const AT: FilesAt = { kind: "agent", agent: "agent-1" };
const CACHE = "src/cache.rs";

type TestBuffer = TextBuffer & {
	readonly type: (text: string) => void;
	readonly undo: () => void;
	readonly applied: LineEdit[][];
};

// A buffer that counts states as an editor's model does.
const buffers = () => {
	const made = new Map<string, TestBuffer>();
	const make: MakeBuffer = (path, start) => {
		let past: { text: string; state: number }[] = [];
		let now = { text: start, state: 1 };
		let states = 1;
		const watching = new Set<() => void>();
		const applied: LineEdit[][] = [];
		const tell = () => watching.forEach((one) => one());
		const set = (text: string) => {
			past = [...past, now];
			now = { text, state: (states += 1) };
			tell();
		};
		const buffer: TestBuffer = {
			text: () => now.text,
			state: () => now.state,
			apply: (edits) => {
				applied.push([...edits]);
				set(applyEdits(now.text, edits));
			},
			watch: (changed) => {
				watching.add(changed);
				return () => watching.delete(changed);
			},
			dispose: () => watching.clear(),
			type: set,
			undo: () => {
				now = past.pop() ?? now;
				tell();
			},
			applied,
		};
		made.set(path, buffer);
		return buffer;
	};
	return { made, make };
};

const sessions: EditorSession[] = [];
const editor = (source: FileCalls = mockEditor(), at = AT) => {
	const { made, make } = buffers();
	const session = createEditorSession(source, at, make);
	sessions.push(session);
	const doc = (path: string) => session.documents.store.getState().open.get(path);
	return { session, buffer: (path: string) => made.get(path)!, doc };
};
afterEach(() => sessions.splice(0).forEach((one) => one.stop()));

describe("an open file", () => {
	it("is dirty while it differs from the disk, and saves only the lines that changed", async () => {
		const mock = mockEditor();
		const asks: FilesAsk[] = [];
		const { session, buffer, doc } = editor({
			files: (at, top, ask) => {
				asks.push(ask);
				return mock.files(at, top, ask);
			},
		});
		await session.documents.open("src/main.rs");
		const text = buffer("src/main.rs").text();
		buffer("src/main.rs").type(text.replace("mod usage;", "mod usage;\nmod extra;"));
		expect(doc("src/main.rs")?.dirty).toBe(true);
		buffer("src/main.rs").undo();
		expect(doc("src/main.rs")?.dirty).toBe(false);

		buffer("src/main.rs").type(text.replace("mod usage;", "mod usage;\nmod extra;"));
		expect(await session.documents.save("src/main.rs")).toBe(true);
		expect(doc("src/main.rs")).toMatchObject({ dirty: false, saving: false, failure: null });
		expect(asks.at(-1)).toMatchObject({
			kind: "write",
			edits: [{ from: 2, to: 2, lines: ["mod extra;"] }],
		});
		expect((await session.files.read("src/main.rs")).text).toContain("mod extra;");
	});

	it("comes in parts when it's long", async () => {
		const files = checkoutFiles(mockEditor(), AT);
		const heard: number[] = [];
		const { text, facts } = await files.read(LONG_FILE, {
			onProgress: (read) => heard.push(read),
		});
		expect(text.length).toBe(facts.bytes);
		expect(text.split("\n")).toHaveLength(facts.lines);
		expect(heard.length).toBeGreaterThan(1);
	});

	it("asks before it shows a secret", async () => {
		const { session, doc } = editor();
		await session.documents.open(".env");
		expect(doc(".env")?.state).toMatchObject({ kind: "refused", why: "secret" });
		await session.documents.open(".env", true);
		expect(doc(".env")?.state).toEqual({ kind: "ready" });
	});

	it("says why a binary one doesn't open, and an old maxd opens none", async () => {
		const { session, doc } = editor();
		await session.documents.open("assets/meter.png");
		expect(doc("assets/meter.png")?.state).toMatchObject({ why: "binary" });
		const old = editor(noEditor);
		await old.session.documents.open(CACHE);
		expect(old.doc(CACHE)?.state).toMatchObject({ why: "too_old" });
	});

	it("goes along with a folder's new name and closes when it's deleted", async () => {
		const { session, doc } = editor();
		await session.documents.open(LIVE_FILE);
		await session.rename("src/usage", "src/meter");
		expect(doc(LIVE_FILE)).toBeUndefined();
		expect(doc("src/meter/meter.rs")?.facts?.path).toBe("src/meter/meter.rs");
		const undo = await session.remove(["src/meter"]);
		expect(session.documents.store.getState().open.size).toBe(0);
		await session.files.undelete(undo);
		expect((await session.files.read("src/meter/meter.rs")).text).toContain("pub fn draw");
	});
});

describe("an agent that writes the same file", () => {
	const write = (mock: ReturnType<typeof mockEditor>, path: string, text: string) =>
		mock.writeAs(AT, "agent-1", path, text);
	const started = async () => {
		const mock = mockEditor();
		const all = editor(mock);
		await all.session.start();
		await all.session.documents.open(CACHE);
		const text = all.buffer(CACHE).text();
		return { mock, text, ...all };
	};

	it("shows at once in one you only look at", async () => {
		const { mock, text, buffer, doc } = await started();
		write(mock, CACHE, text.replace("from_secs(30)", "from_secs(60)"));
		await vi.waitFor(() => expect(buffer(CACHE).text()).toContain("from_secs(60)"));
		expect(buffer(CACHE).applied).toHaveLength(1);
		expect(doc(CACHE)).toMatchObject({
			dirty: false,
			conflict: null,
			takenIn: { by: "agent-1", count: 1 },
		});
	});

	it("goes on top of your changes to other lines, and one save writes both", async () => {
		const { mock, text, session, buffer, doc } = await started();
		buffer(CACHE).type(text.replace("//! What", "//! Just what"));
		write(mock, CACHE, text.replace("from_secs(30)", "from_secs(60)"));
		await vi.waitFor(() => expect(doc(CACHE)?.takenIn?.count).toBe(1));
		expect(doc(CACHE)).toMatchObject({ dirty: true, conflict: null });
		expect(await session.documents.save(CACHE)).toBe(true);
		const { text: disk } = await session.files.read(CACHE);
		expect(disk).toContain("//! Just what");
		expect(disk).toContain("from_secs(60)");
	});

	it("waits for you when you both changed a line, and loses neither", async () => {
		const { mock, text, session, buffer, doc } = await started();
		const mine = text.replace("from_secs(30)", "from_secs(45)");
		const theirs = text.replace("from_secs(30)", "from_secs(60)");
		buffer(CACHE).type(mine);
		write(mock, CACHE, theirs);
		await vi.waitFor(() => expect(doc(CACHE)?.conflict).toMatchObject({ disk: theirs }));
		expect(buffer(CACHE).text()).toBe(mine);
		expect(await session.documents.save(CACHE)).toBe(false);
		expect((await session.files.read(CACHE)).text).toBe(theirs);

		session.documents.keepMine(CACHE);
		expect(doc(CACHE)).toMatchObject({ conflict: null, dirty: true });
		expect(await session.documents.save(CACHE)).toBe(true);
		expect((await session.files.read(CACHE)).text).toBe(mine);
	});

	it("never gets written over by a save that comes just after it", async () => {
		// No watch runs here, so the save is the first to hear of it.
		const mock = mockEditor();
		const { session, buffer, doc } = editor(mock);
		await session.documents.open(CACHE);
		const text = buffer(CACHE).text();
		buffer(CACHE).type(text.replace("//! What", "//! Just what"));
		write(mock, CACHE, text.replace("from_secs(30)", "from_secs(60)"));
		expect(await session.documents.save(CACHE)).toBe(false);
		expect(doc(CACHE)?.failure).toContain("changed as you saved");
		expect(buffer(CACHE).text()).toContain("from_secs(60)");
		expect(await session.documents.save(CACHE)).toBe(true);
	});

	it("takes the disk's text back when you say so", async () => {
		const { session, text, buffer, doc } = await started();
		buffer(CACHE).type("nothing");
		await session.documents.revert(CACHE);
		expect(buffer(CACHE).text()).toBe(text);
		expect(doc(CACHE)?.dirty).toBe(false);
	});

	it("says a deleted file is gone, and a save makes it again", async () => {
		const { session, text, doc } = await started();
		await session.files.remove([CACHE]);
		await vi.waitFor(() => expect(doc(CACHE)?.conflict).toMatchObject({ disk: null }));
		session.documents.keepMine(CACHE);
		expect(await session.documents.save(CACHE)).toBe(true);
		expect((await session.files.read(CACHE)).text).toBe(text);
	});
});

describe("files that are in another folder all at once", () => {
	const ELSEWHERE = "/Users/me/code/another-app";
	const opened = async () => {
		const mock = mockEditor();
		const files = vi.fn(mock.files);
		const all = editor({ files });
		await all.session.start();
		await all.session.documents.open(CACHE);
		await all.session.documents.open("src/main.rs");
		const text = all.buffer(CACHE).text();
		const state = () => all.session.explorer.store.getState();
		return { mock, files, text, state, ...all };
	};

	it("get nothing that was meant for the ones you opened", async () => {
		const { mock, files, session, text, buffer, doc, state } = await opened();
		buffer(CACHE).type(`${text}mine`);
		mock.moveTo(AT, ELSEWHERE);
		mock.writeAs(AT, null, "src/main.rs", "fn theirs() {}\n");
		await vi.waitFor(() => expect(state().root).toBeNull());
		expect(state().failure).toContain("another folder");
		// What's open stays as it was, and a save says why it can't.
		expect(buffer("src/main.rs").text()).toContain("mod cache;");
		expect(await session.documents.save(CACHE)).toBe(false);
		expect(doc(CACHE)).toMatchObject({ dirty: true, conflict: null });
		expect(doc(CACHE)?.failure).toContain("another folder");
		// Nobody goes there without your word, however long it takes.
		const asked = files.mock.calls.length;
		await expect(session.files.remove([CACHE])).rejects.toMatchObject({ why: "moved" });
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(files.mock.calls.length).toBe(asked);
	});

	it("open once you say so, and ask before your changes go in", async () => {
		const { mock, session, text, buffer, doc, state } = await opened();
		// The same change would go on top of another line in the file you opened.
		buffer(CACHE).type(text.replace("//! What", "//! Just what"));
		mock.moveTo(AT, ELSEWHERE);
		const theirs = text.replace("from_secs(30)", "from_secs(60)");
		mock.writeAs(AT, null, CACHE, theirs);
		mock.writeAs(AT, null, "src/main.rs", "fn theirs() {}\n");
		await vi.waitFor(() => expect(state().root).toBeNull());
		await session.start();
		expect(state().root?.path).toBe(ELSEWHERE);
		await vi.waitFor(() => expect(buffer("src/main.rs").text()).toBe("fn theirs() {}\n"));
		await vi.waitFor(() => expect(doc(CACHE)?.conflict).toMatchObject({ disk: theirs }));
		expect(buffer(CACHE).text()).toContain("//! Just what");
		expect(await session.documents.save(CACHE)).toBe(false);
		expect((await session.files.read(CACHE)).text).toBe(theirs);
	});

	it("wait for you too when the file there is the same", async () => {
		const { mock, session, text, buffer, doc, state } = await opened();
		mock.moveTo(AT, ELSEWHERE);
		await vi.waitFor(() => expect(state().root).toBeNull());
		buffer(CACHE).type(`${text}mine`);
		await session.start();
		expect(await session.documents.save(CACHE)).toBe(false);
		expect(doc(CACHE)?.conflict).toMatchObject({ disk: text });
		session.documents.keepMine(CACHE);
		expect(await session.documents.save(CACHE)).toBe(true);
		// One you change from now on is one you saw there.
		buffer("src/main.rs").type("fn mine() {}\n");
		expect(await session.documents.save("src/main.rs")).toBe(true);
	});
});

describe("text you type as the files go to another folder", () => {
	const ELSEWHERE = "/Users/me/code/another-app";
	const moving = async () => {
		const mock = mockEditor();
		// How the device answers when it's asked where the files are.
		let opens: () => Promise<boolean> = async () => true;
		const files: FileCalls["files"] = async (at, top, ask) => {
			const found = ask.kind !== "open" || (await opens());
			return found
				? mock.files(at, top, ask)
				: {
						status: "ok",
						data: { kind: "refused", why: "missing", reason: "The folder is gone." },
					};
		};
		const all = editor({ files });
		await all.session.start();
		await all.session.documents.open(CACHE);
		const text = all.buffer(CACHE).text();
		mock.moveTo(AT, ELSEWHERE);
		await vi.waitFor(() => expect(all.session.explorer.store.getState().root).toBeNull());
		const answers = (next: typeof opens) => void (opens = next);
		const onDisk = async () => (await checkoutFiles(mock, AT).read(CACHE)).text;
		return { mock, text, answers, onDisk, ...all };
	};

	it("asks first when you type while the other folder opens", async () => {
		const { session, text, buffer, doc, answers, onDisk } = await moving();
		let answer: (found: boolean) => void = () => {};
		answers(() => new Promise((resolve) => (answer = resolve)));
		const started = session.start();
		buffer(CACHE).type(`${text}mine`);
		answer(true);
		await started;
		expect(await session.documents.save(CACHE)).toBe(false);
		expect(doc(CACHE)?.conflict).toMatchObject({ disk: text });
		expect(await onDisk()).toBe(text);
	});

	it("asks first when you type after a try that failed", async () => {
		const { mock, session, text, buffer, doc, answers, onDisk } = await moving();
		answers(async () => false);
		await session.start();
		buffer(CACHE).type(text.replace("//! What", "//! Just what"));
		// Nothing goes there meanwhile either.
		expect(await session.documents.save(CACHE)).toBe(false);
		const theirs = text.replace("from_secs(30)", "from_secs(60)");
		mock.writeAs(AT, null, CACHE, theirs);
		answers(async () => true);
		await session.start();
		expect(await session.documents.save(CACHE)).toBe(false);
		expect(doc(CACHE)?.conflict).toMatchObject({ disk: theirs });
		expect(buffer(CACHE).text()).not.toContain("from_secs(60)");
		expect(await onDisk()).toBe(theirs);
	});

	it("goes to the folder you see when the same one opens again", async () => {
		const { mock, session, text, buffer, doc } = await moving();
		mock.moveTo(AT, "/Users/me/code/example-app");
		buffer(CACHE).type(`${text}mine`);
		await session.start();
		expect(await session.documents.save(CACHE)).toBe(true);
		expect(doc(CACHE)?.conflict).toBeNull();
	});
});

describe("the Explorer", () => {
	const names = (session: EditorSession) =>
		explorerRows(session.explorer.store.getState()).map((row) => row.path);

	it("reads a folder when it opens and hears of new files in it", async () => {
		const mock = mockEditor();
		const { session } = editor(mock);
		await session.start();
		expect(names(session)).toContain("src");
		expect(names(session)).not.toContain(CACHE);
		await session.explorer.toggle("src");
		expect(names(session)).toContain(CACHE);
		mock.writeAs(AT, null, "src/new.rs", "");
		await vi.waitFor(() => expect(names(session)).toContain("src/new.rs"));
		await session.explorer.toggle("src");
		expect(names(session)).not.toContain(CACHE);
	});

	it("marks files and the folders around them, and dims nothing it shouldn't", async () => {
		const { session } = editor();
		await session.start();
		await session.explorer.reveal(CACHE);
		const row = (path: string) =>
			explorerRows(session.explorer.store.getState()).find((one) => one.path === path);
		expect(row("src")?.mark).toBe("modified");
		expect(row(CACHE)?.mark).toBe("modified");
		expect(row("src/main.rs")?.mark).toBeNull();
		expect(row("target")?.entry).toMatchObject({ kind: "folder", ignored: true });
	});

	it("marks a file an agent changed since, and asks git now and then only", async () => {
		const mock = mockEditor();
		const files = vi.fn(mock.files);
		const { session } = editor({ files });
		await session.start();
		await session.explorer.toggle("src");
		const mark = () => session.explorer.store.getState().marks.get("src/new.rs");
		for (let i = 0; i < 5; i += 1) {
			mock.writeAs(AT, "agent-1", `src/new${i}.rs`, "");
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		mock.writeAs(AT, "agent-1", "src/new.rs", "");
		await vi.waitFor(() => expect(mark()).toBe("untracked"), { timeout: 5_000 });
		const reads = files.mock.calls.filter(([, , ask]) => ask.kind === "marks").length;
		expect(reads).toBeLessThanOrEqual(3);
	});

	it("asks about the repository's settings before git reads its marks", async () => {
		const { session } = editor(mockEditor(), { kind: "agent", agent: UNTRUSTED_AGENT });
		await session.start();
		const { store, readMarks } = session.explorer;
		expect(store.getState().trust?.token).toBe(UNTRUSTED.token);
		await readMarks(UNTRUSTED.token);
		expect(store.getState().trust).toBeNull();
		expect(store.getState().marks.size).toBeGreaterThan(0);
	});

	it("says when a folder holds more than it shows", async () => {
		const { session } = editor();
		await session.start();
		await session.explorer.reveal("tests/fixtures/answers/answer-1.json");
		expect(
			explorerRows(session.explorer.store.getState()).some((row) => row.note === "more")
		).toBe(true);
	});
});

describe("asking the device", () => {
	it("searches the text and leaves secrets out", async () => {
		const { session } = editor();
		const found = await new Promise<Found>((resolve) => {
			session.files.search(
				{
					text: "FRESH",
					regex: false,
					case: true,
					word: false,
					include: [],
					exclude: [],
					ignored: false,
				},
				(all) => all.done && resolve(all)
			);
		});
		expect(found.files.map((file) => file.path)).toEqual([CACHE]);
		expect(found.secrets).toBe(1);
		expect(found.failure).toBeNull();
	});

	it("asks about a delete that takes long until it hears how it went", async () => {
		const mock = mockEditor();
		const undos: string[] = [];
		const files: FileCalls["files"] = async (at, top, ask) => {
			if (ask.kind !== "delete") return mock.files(at, top, ask);
			undos.push(ask.undo);
			return undos.length < 3
				? {
						status: "ok",
						data: { kind: "refused", why: "unreachable", reason: "It takes long." },
					}
				: mock.files(at, top, ask);
		};
		vi.useFakeTimers();
		try {
			const checkout = checkoutFiles({ files }, AT);
			const removed = checkout.remove([CACHE]);
			await vi.runAllTimersAsync();
			const undo = await removed;
			expect(undos).toEqual([undo, undo, undo]);
			await checkout.undelete(undo);
			expect((await checkout.read(CACHE)).facts.path).toBe(CACHE);
		} finally {
			vi.useRealTimers();
		}
	});

	it("still offers the undo of a delete that goes on for minutes", async () => {
		const files: FileCalls["files"] = async (at, top, ask) =>
			ask.kind === "delete"
				? {
						status: "ok",
						data: { kind: "refused", why: "unreachable", reason: "It takes long." },
					}
				: mockEditor().files(at, top, ask);
		vi.useFakeTimers();
		try {
			const removed = checkoutFiles({ files }, AT)
				.remove([CACHE])
				.catch((error: unknown) => error);
			await vi.runAllTimersAsync();
			const error = await removed;
			expect(error).toBeInstanceOf(StillDeleting);
			expect((error as StillDeleting).undo).toMatch(/^[0-9a-f-]{36}$/);
		} finally {
			vi.useRealTimers();
		}
	});

	it("ends a search that a container never does", async () => {
		let asks = 0;
		let stopped = 0;
		const line = { line: 1, text: "x", before: 0, spans: [{ from: 0, to: 1 }] };
		const source: FileCalls = {
			files: async (_, __, ask) => {
				if (ask.kind === "open")
					return {
						status: "ok",
						data: {
							kind: "opened",
							root: { path: "/work", folder: "", git: true, ignores_case: false },
						},
					};
				if (ask.kind === "stop_search") {
					stopped += 1;
					return { status: "ok", data: { kind: "done" } };
				}
				asks += 1;
				const files = Array.from({ length: 1_000 }, (_, i) => ({
					path: `${asks}/${i}`,
					lines: i % 2 === 0 ? [line, line, line] : [],
				}));
				return {
					status: "ok",
					data: { kind: "found", files, done: false, truncated: false, secrets: 0 },
				};
			},
		};
		const query = {
			text: "x",
			regex: false,
			case: true,
			word: false,
			include: [],
			exclude: [],
			ignored: false,
		};
		const found = await new Promise<Found>((resolve) => {
			checkoutFiles(source, AT).search(query, (all) => all.done && resolve(all));
		});
		expect(found.truncated).toBe(true);
		expect(found.lines).toBeLessThanOrEqual(10_002);
		expect(found.files.every((file) => file.lines.length > 0)).toBe(true);
		expect(asks).toBeLessThan(10);
		await vi.waitFor(() => expect(stopped).toBe(1));
	});

	it("asks nothing once a session stopped", async () => {
		const mock = mockEditor();
		const files = vi.fn(mock.files);
		const { session } = editor({ files });
		await session.start();
		session.stop();
		await vi.waitFor(() =>
			expect(files.mock.lastCall?.[2]).toMatchObject({
				kind: "watch",
				folders: [],
				files: [],
			})
		);
		const asked = files.mock.calls.length;
		mock.writeAs(AT, null, "new.rs", "");
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(files.mock.calls.length).toBe(asked);
	});

	it("doesn't ask over and over about a change it can't take in", async () => {
		const files = vi.fn(async () => ({
			status: "ok" as const,
			data: { kind: "changed" as const, folders: [""], files: [], marks: false },
		}));
		const watch = checkoutFiles({ files }, AT).watch(
			() => ({ folders: [{ path: "", stamp: "old" }], files: [], marks: null }),
			async () => {}
		);
		await new Promise((resolve) => setTimeout(resolve, 100));
		watch.stop();
		expect(files.mock.calls.length).toBeLessThanOrEqual(2);
	});
});
