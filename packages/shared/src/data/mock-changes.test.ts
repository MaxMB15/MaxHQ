// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { patchLines } from "../timeline/diff";
import { readMockChanges } from "./mock-changes";

const read = (of: Parameters<typeof readMockChanges>[0]["of"]) => {
	const found = readMockChanges({ of, part: { kind: "files" }, trusted: null });
	if (found.kind !== "files") throw new Error("expected files");
	return found.changes;
};

describe("the sample checkout", () => {
	it("counts in its list what its patches show", () => {
		const { files } = read({ kind: "branch", base: null });
		const found = readMockChanges({
			of: { kind: "branch", base: null },
			part: { kind: "patches", paths: files.map(({ path, from }) => ({ path, from })) },
			trusted: null,
		});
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
});
