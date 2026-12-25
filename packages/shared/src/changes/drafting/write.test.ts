// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { ChangedFile, Changes, ChangesAsk, ChangesRead } from "../../bindings";
import { readMockChanges } from "../../data/mock-changes";
import { type DraftHost, type DraftJob, type RunDraft, writeDraft } from "./write";

const SAID = "The meter keeps its last answer while it reads a new one, so it no longer blinks.";
const KEY = `gh${"p"}_${"a1".repeat(18)}`;

const file = (path: string, over: Partial<ChangedFile> = {}): ChangedFile => ({
	path,
	from: null,
	status: "modified",
	additions: 1,
	deletions: 0,
	binary: false,
	untracked: false,
	conflict: false,
	stamp: "1",
	...over,
});
const FILES = [
	file("src/meter.ts"),
	file(".env.local", { secret: true }),
	file("src/token.ts"),
	file("src/other.ts"),
];
/** What of them isn't committed. */
const LOOSE = [FILES[1]!, FILES[3]!];
const DIFFS: Record<string, string> = {
	"src/meter.ts": "@@ -1 +1 @@\n+// Keeps the last answer.",
	".env.local": "@@ -1 +1 @@\n+PASSWORD=hunter2",
	"src/token.ts": `@@ -1 +1 @@\n+const token = "${KEY}";`,
	"src/other.ts": "@@ -1 +1 @@\n+// Not ticked.",
};
const COMMITS = [
	{ id: "c3", title: "fix(meter): keep the last answer", at: 3 },
	{ id: "c2", title: "feat(meter): say how old it is", at: 2 },
	{ id: "c1", title: "docs: the meter's page", at: 1 },
];

const setup = (
	over: Partial<DraftJob> = {},
	answer: string | null = "fix: keep the last answer"
) => {
	const read = readMockChanges({
		of: { kind: "uncommitted" },
		part: { kind: "files" },
		trusted: null,
	});
	if (read.kind !== "files") throw new Error("no files");
	const changes: Changes = {
		...read.changes,
		files: FILES,
		bases: ["origin/main"],
		branch: "fix/meter",
		against: "c1",
		commits: COMMITS,
	};
	const ask = vi.fn(async ({ of, part }: ChangesAsk): Promise<ChangesRead> =>
		part.kind === "files"
			? {
					kind: "files",
					// The branch has everything, and two of its files aren't committed.
					changes: of.kind === "branch" ? changes : { ...changes, files: LOOSE },
				}
			: {
					kind: "patches",
					patches: part.paths.map(({ path }) => ({
						path,
						patch: DIFFS[path] ?? null,
						missing: null,
					})),
				}
	);
	const write = vi.fn<DraftHost["write"]>(async () => answer);
	const stop = vi.fn();
	const computer = vi.fn<RunDraft>(() => ({ answer: Promise.resolve(answer), stop }));
	const host: DraftHost = {
		ask,
		trust: { read: () => "yes", write: () => {} },
		write,
		computer,
	};
	const run = writeDraft(host, {
		kind: "commit",
		writer: { kind: "account", account: "own", model: "haiku" },
		changes,
		picked: new Set(["src/meter.ts", ".env.local", "src/token.ts"]),
		base: null,
		body: "",
		said: SAID,
		before: null,
		again: 0,
		...over,
	});
	return { run, ask, write, computer, stop };
};
const COMPUTER = { writer: { kind: "computer" } } as const;

describe("writeDraft", () => {
	it("sends an account the ticked files, the last subjects and what the agent said", async () => {
		const { run, write, ask } = setup();
		expect(await run.text).toBe("fix: keep the last answer");
		const [account, sent] = write.mock.calls[0]!;
		expect([account, sent.model]).toEqual(["own", "haiku"]);
		expect(sent.text).toContain("Keeps the last answer.");
		expect(sent.text).toContain("docs: the meter's page");
		expect(sent.text).toContain(SAID);
		expect(sent.text).toContain("The branch is called fix/meter.");
		expect(sent.text).not.toContain("src/other.ts");
		expect(ask.mock.calls[0]![0]).toMatchObject({
			of: { kind: "uncommitted" },
			trusted: "yes",
		});
	});

	it("never sends a secret: not a file that holds one, and not a diff with one in it", async () => {
		const { run, write, ask } = setup();
		await run.text;
		const { part } = ask.mock.calls[0]![0];
		// The file isn't even read. Its name still counts as changed.
		expect(part.kind === "patches" && part.paths.map(({ path }) => path)).not.toContain(
			".env.local"
		);
		const { text } = write.mock.calls[0]![1];
		expect(text).toContain(".env.local +1 -0");
		expect(text).not.toMatch(/hunter2|PASSWORD/);
		expect(text).toContain("src/token.ts +1 -0");
		expect(text).not.toContain(KEY);
	});

	it("takes out credits, whatever the model adds", async () => {
		const { run } = setup({}, "fix: keep it\n\nWhy.\n\nCo-Authored-By: Claude <a@b.c>");
		expect(await run.text).toBe("fix: keep it\n\nWhy.");
	});

	it("asks for another when there's a draft already", async () => {
		const { run, write } = setup({ before: "fix: the meter" });
		await run.text;
		expect(write.mock.calls[0]![1].text).toContain("Write a different one:\nfix: the meter");
	});

	it("says when the account's device is too old", async () => {
		await expect(setup({}, null).run.text).rejects.toThrow(/newer maxd/);
	});
});

describe("this computer's model", () => {
	it("writes one line in the repository's own style", async () => {
		const { run, write } = setup(COMPUTER, "feat: keep the last answer.\nAnd more");
		// The branch says it's a fix, and the last subjects name the meter.
		expect(await run.text).toBe("fix: keep the last answer");
		expect(write).not.toHaveBeenCalled();
	});

	it("is told how many drafts came before, since it repeats itself otherwise", async () => {
		const { run, computer } = setup({ ...COMPUTER, before: "fix: the meter", again: 2 });
		await run.text;
		expect(computer.mock.calls[0]![1]).toBe(2);
	});

	it("doesn't guess from a diff alone", async () => {
		for (const said of [null, "Done."]) {
			const { run, computer } = setup({ ...COMPUTER, said });
			await expect(run.text).rejects.toThrow(/hasn't said yet/);
			expect(computer).not.toHaveBeenCalled();
		}
	});

	it("drops a worked example it gave back", async () => {
		const { run } = setup(
			COMPUTER,
			"Fix: count an item added twice instead of listing it again."
		);
		expect(await run.text).toBe("");
	});

	it("stops when you type", async () => {
		const { run, computer, stop } = setup(COMPUTER);
		await vi.waitFor(() => expect(computer).toHaveBeenCalled());
		run.stop();
		expect(stop).toHaveBeenCalledOnce();
		const early = setup(COMPUTER);
		early.run.stop();
		expect(await early.run.text).toBe("");
		expect(early.computer).not.toHaveBeenCalled();
	});
});

describe("a pull request", () => {
	const PULL = { kind: "pull", base: "main", picked: new Set<string>() } as const;

	it("reads the whole branch against its base, with the branch's own commits", async () => {
		const { run, write, ask } = setup(PULL, "# Keep the last answer\nIt blinked.");
		expect(await run.text).toBe("Keep the last answer\n\nIt blinked.");
		expect(ask.mock.calls[0]![0].of).toEqual({ kind: "branch", base: "origin/main" });
		const { system, text } = write.mock.calls[0]![1];
		expect(system).toContain("pull request");
		expect(text).toContain(
			"The commits in it:\nfeat(meter): say how old it is\nfix(meter): keep the last answer"
		);
	});

	it("keeps the description when this computer writes only a title for one commit", async () => {
		const one = COMMITS.splice(1, 1);
		const { run } = setup({ ...PULL, ...COMPUTER, body: "It blinked before." });
		expect(await run.text).toBe("fix: keep the last answer\n\nIt blinked before.");
		COMMITS.splice(1, 0, ...one);
	});

	it("leaves out what isn't committed, which the request won't have", async () => {
		const { run, write, ask } = setup(PULL);
		await run.text;
		const { text } = write.mock.calls[0]![1];
		expect(text).toContain("src/meter.ts +1 -0");
		expect(text).not.toMatch(/src\/other\.ts|\.env\.local/);
		const read = ask.mock.calls.flatMap(([{ part }]) =>
			part.kind === "patches" ? part.paths.map(({ path }) => path) : []
		);
		expect(read.sort()).toEqual(["src/meter.ts", "src/token.ts"]);
	});

	it("lists the commits under this computer's title", async () => {
		const { run } = setup({ ...PULL, ...COMPUTER, said: null });
		expect(await run.text).toBe(
			"fix: keep the last answer\n\n- feat(meter): say how old it is\n- fix(meter): keep the last answer"
		);
	});
});
