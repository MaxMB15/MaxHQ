// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { readsAsHostKey } from "./host-key";

/** A key as ssh writes it, from its parts. */
const keyOf = (kind: string, ...parts: readonly string[]): string =>
	`${kind} ${btoa([kind, ...parts].map((part) => `\0\0\0${String.fromCharCode(part.length)}${part}`).join(""))}`;

const ED25519 = keyOf("ssh-ed25519", "k".repeat(32));

describe("readsAsHostKey", () => {
	it("takes a whole key, with a comment after it or not", () => {
		expect(readsAsHostKey(ED25519)).toBe(true);
		expect(readsAsHostKey(`  ${ED25519} root@server\n`)).toBe(true);
		expect(readsAsHostKey(keyOf("ecdsa-sha2-nistp256", "nistp256", "k".repeat(65)))).toBe(true);
	});

	it("refuses a key that lost its end, or isn't one", () => {
		expect(readsAsHostKey("ssh-ed25519 AAAA")).toBe(false);
		expect(readsAsHostKey(ED25519.slice(0, -4))).toBe(false);
		expect(readsAsHostKey(ED25519.slice(0, -1))).toBe(false);
		expect(readsAsHostKey("ssh-ed25519")).toBe(false);
		expect(readsAsHostKey("")).toBe(false);
		expect(readsAsHostKey("ssh-ed25519 not*base64!!")).toBe(false);
	});

	it("refuses a key named as another kind, or a line that starts with the host", () => {
		expect(readsAsHostKey(ED25519.replace("ssh-ed25519", "ssh-rsa"))).toBe(false);
		expect(readsAsHostKey(`server ${ED25519}`)).toBe(false);
	});
});
