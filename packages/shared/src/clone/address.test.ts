// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { readAddress, remoteKey, shownAddress } from "./address";

// maxd's check reads the same file.
const addresses = JSON.parse(
	readFileSync(
		new URL("../../../../crates/daemon/fixtures/clone-addresses.json", import.meta.url),
		"utf8"
	)
) as { read: { typed: string; url: string; name: string }[]; refused: string[] };

const urlOf = (typed: string) => {
	const read = readAddress(typed);
	return read.ok ? read.address.url : null;
};

describe("what you type for a repository", () => {
	it.each(addresses.read)("reads $typed", ({ typed, url, name }) => {
		expect(readAddress(typed)).toMatchObject({ ok: true, address: { url, name } });
	});

	it.each(addresses.refused)("refuses %j", (typed) => {
		expect(urlOf(typed)).toBeNull();
	});

	it("needs a name after the owner where every repository has both", () => {
		expect(urlOf("https://github.com/owner")).toBeNull();
		expect(urlOf("https://git.example.com/app")).toBe("https://git.example.com/app");
	});

	it("sends an address as it reads it again", () => {
		for (const { url } of addresses.read) expect(urlOf(url)).toBe(url);
	});

	it("says when it left a sign-in out, and never keeps one", () => {
		const secret = (typed: string) => {
			const read = readAddress(typed);
			expect(JSON.stringify(read)).not.toContain("hunter2");
			return read.ok && read.address.hadSecret;
		};
		expect(secret("https://hunter2@github.com/owner/name.git")).toBe(true);
		expect(secret("https://user:hunter2@git.example.com/owner/name")).toBe(true);
		expect(secret("ssh://git:hunter2@git.example.com/owner/name")).toBe(true);
		expect(secret("https://github.com/owner/name.git?token=hunter2")).toBe(true);
		expect(secret("https://github.com/owner/name/blob/main/a.ts?plain=1#L3")).toBe(false);
	});

	it("tells a repository apart however its address is written", () => {
		const key = "github.com/owner/name";
		for (const repo of [
			"git@github.com:Owner/Name.git",
			"https://github.com/owner/name",
			"ssh://git@github.com:22/owner/name.git",
		])
			expect(remoteKey(repo)).toBe(key);
		expect(remoteKey("/srv/name.git")).toBeNull();
		expect(remoteKey(null)).toBeNull();
	});

	it("shows a GitHub one short", () => {
		const shown = (typed: string) => {
			const read = readAddress(typed);
			return read.ok ? shownAddress(read.address) : null;
		};
		expect(shown("https://github.com/owner/name.git")).toBe("owner/name");
		expect(shown("https://gitlab.com/group/app")).toBe("https://gitlab.com/group/app.git");
	});
});
