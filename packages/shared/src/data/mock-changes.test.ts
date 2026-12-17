// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { patchLines } from "../timeline/diff";
import { LONG_CHANGES_AGENT, readMockChanges, UNTRUSTED_AGENT } from "./mock-changes";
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
