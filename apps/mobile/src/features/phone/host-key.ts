// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

/**
 * Whether text reads as a whole SSH host key, such as `ssh-ed25519 AAAA…`.
 * The key is base64 of its parts, each after its length in four bytes, with
 * its kind first, so one that lost its end doesn't add up.
 */
export const readsAsHostKey = (text: string): boolean => {
	const [kind, key = ""] = text.trim().split(/\s+/);
	if (key === "" || key.length % 4 !== 0) return false;
	let bytes: string;
	try {
		bytes = atob(key);
	} catch {
		return false;
	}
	const parts: string[] = [];
	let at = 0;
	while (at < bytes.length) {
		const length = [0, 1, 2, 3].reduce((sum, i) => sum * 256 + bytes.charCodeAt(at + i), 0);
		const start = at + 4;
		at = start + length;
		// Past the end, or no number once the length itself is cut.
		if (!(at <= bytes.length)) return false;
		parts.push(bytes.slice(start, at));
	}
	return parts.length > 1 && parts[0] === kind;
};
