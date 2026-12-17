// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { patchLines } from "../timeline/diff";
import type { Terminal } from "../bindings";
import { commitCommand, pushCommand } from "../changes/git-commands";
import {
	leftAfterRuns,
	LONG_CHANGES_AGENT,
	readMockChanges,
	UNTRUSTED_AGENT,
} from "./mock-changes";
import { mockEntities } from "./mock-view";

const read = (of: Parameters<typeof readMockChanges>[0]["of"], agent?: string) => {
	const found = readMockChanges({ of, part: { kind: "files" }, trusted: null }, agent);
	if (found.kind !== "files") throw new Error("expected files");
	return found.changes;
};

describe("the sample checkout", () => {
	it.each([undefined, LONG_CHANGES_AGENT])("counts what its patches show, for %s", (agent) => {
		const { files } = read({ kind: "branch", base: null }, agent);
		const found = readMockChanges(
			{
				of: { kind: "branch", base: null },
				part: { kind: "patches", paths: files.map(({ path, from }) => ({ path, from })) },
				trusted: null,
			},
			agent
		);
		if (found.kind !== "patches") throw new Error("expected patches");
		expect(found.patches.map((one) => one.path)).toEqual(files.map((one) => one.path));
		found.patches.forEach((one, at) => {
			const file = files[at]!;
			expect(one.missing).toBe(file.binary ? "binary" : null);
			const lines = patchLines(one.patch ?? "");
			const count = (type: string) => lines.filter((line) => line.type === type).length;
			expect([one.path, count("add"), count("remove")]).toEqual([
				file.path,
				file.additions,
				file.deletions,
			]);
		});
	});

	it("adds the branch's own commits only when it compares with a branch", () => {
		const loose = read({ kind: "uncommitted" });
		const branch = read({ kind: "branch", base: "origin/dev" });
		expect(loose.base).toBeNull();
		expect(branch.base).toBe("origin/dev");
		expect(branch.files.length).toBe(loose.files.length + 1);
	});

	it("shows the commits and the push you made", () => {
		const all = read({ kind: "uncommitted" });
		const ask = {
			of: { kind: "uncommitted" },
			part: { kind: "files" },
			trusted: null,
		} as const;
		const after = (...commands: (readonly [string, number])[]) => {
			const runs = commands.map(
				([command, code]) =>
					({
						entity: "terminal",
						agent: "a",
						kind: { type: "run", command, private: true },
						status: { state: "exited", code, signal: null },
					}) as unknown as Terminal & { entity: "terminal" }
			);
			const found = readMockChanges(ask, "a", leftAfterRuns(runs, "a"));
			if (found.kind !== "files") throw new Error("expected files");
			return [found.changes.files.map((file) => file.path), found.changes.unpushed];
		};
		const paths = all.files.map((file) => file.path);
		const commit = (picked: readonly string[]) => {
			const made = commitCommand("sh", {
				changes: all,
				picked: new Set(picked),
				message: "Keep it, then push it",
			});
			if ("tooLong" in made) throw new Error("too long");
			return made.command;
		};
		const push = pushCommand("sh", all.root, {
			remote: "origin",
			branch: "usage-cache",
			to: "usage-cache",
			follow: false,
		});
		expect(after()).toEqual([paths, 1]);
		expect(after([commit(paths), 1])).toEqual([paths, 1]);
		expect(after([commit(paths.slice(1)), 0])).toEqual([paths.slice(0, 1), 2]);
		expect(after([commit(paths), 0])).toEqual([[], 2]);
		expect(after([commit(paths), 0], [push, 0])).toEqual([[], 0]);
	});

	it("has a long file with wide lines for one agent", () => {
		const of = { kind: "uncommitted" } as const;
		const usual = read(of).files.map((file) => file.path);
		const more = read(of, LONG_CHANGES_AGENT).files.filter(
			(file) => !usual.includes(file.path)
		);
		expect(more).toHaveLength(1);
		expect(more[0]!.additions).toBeGreaterThanOrEqual(300);
		const { path, from } = more[0]!;
		const found = readMockChanges(
			{ of, part: { kind: "patches", paths: [{ path, from }] }, trusted: null },
			LONG_CHANGES_AGENT
		);
		const patch = found.kind === "patches" ? found.patches[0]!.patch! : "";
		expect(Math.max(...patch.split("\n").map((line) => line.length))).toBeGreaterThan(120);
	});

	it("asks one agent's user to agree before it shows anything", () => {
		const ask = (trusted: string | null) =>
			readMockChanges(
				{ of: { kind: "uncommitted" }, part: { kind: "files" }, trusted },
				UNTRUSTED_AGENT
			);
		const first = ask(null);
		if (first.kind !== "needs_trust") throw new Error("expected a question");
		expect(first.settings.length).toBeGreaterThan(0);
		expect(ask("another").kind).toBe("needs_trust");
		expect(ask(first.token).kind).toBe("files");
	});

	it("names agents the sample view has", () => {
		const ids = mockEntities(Date.now()).flatMap((e) => (e.entity === "agent" ? [e.id] : []));
		expect(ids).toEqual(expect.arrayContaining([LONG_CHANGES_AGENT, UNTRUSTED_AGENT]));
	});
});
