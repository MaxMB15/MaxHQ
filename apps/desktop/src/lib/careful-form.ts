// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The keys of a form that publishes something, deletes something or gives
// lasting rights. A plain Return never sends one: in a field it moves on to
// the next. ⌘Return sends it, and so does its own button.

import type { KeyboardEvent } from "react";

import { isInside } from "@/lib/meant-keys";

const FIELD =
	'input:not([type="hidden"], [type="checkbox"], [type="radio"], [aria-hidden="true"]), textarea';

/** The `onKeyDown` of such a form. */
export const carefulKeys = (event: KeyboardEvent<HTMLFormElement>): void => {
	if (event.key !== "Enter" || event.defaultPrevented) return;
	if (event.nativeEvent.isComposing || !isInside(event)) return;
	const { currentTarget: form, target } = event;
	if (event.metaKey || event.ctrlKey) {
		event.preventDefault();
		event.stopPropagation();
		if (!event.repeat)
			form.querySelector<HTMLElement>('[type="submit"]:not(:disabled)')?.click();
		return;
	}
	// Return on a box to tick sends a form too.
	if (!(target instanceof HTMLElement) || !target.matches('input, [role="checkbox"]')) return;
	event.preventDefault();
	const fields = [...form.elements].filter((field) => field.matches(FIELD));
	const at = fields.indexOf(target);
	const next = at < 0 ? undefined : fields[at + 1];
	if (next instanceof HTMLElement && !event.repeat) next.focus();
};
