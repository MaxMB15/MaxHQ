// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One value for each source, window or list, made when it's first asked for
// and gone with what it was made for.

/**
 * Makes `create`'s value for a key the first time, and gives the same one
 * after that. `by` names what the value lasts as long as, when that's only a
 * part of the key.
 */
export const perSource = <K extends object, V>(
	create: (key: K) => V,
	by: (key: K) => object = (key) => key
): ((key: K) => V) => {
	const made = new WeakMap<object, { readonly value: V }>();
	return (key) => {
		const part = by(key);
		let held = made.get(part);
		if (!held) {
			held = { value: create(key) };
			made.set(part, held);
		}
		return held.value;
	};
};
