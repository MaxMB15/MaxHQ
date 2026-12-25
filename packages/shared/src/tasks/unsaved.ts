// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The task editors you closed without saving, so a swipe or a stray Esc
// doesn't cost you a prompt. They last while the app runs, and a signing
// secret never goes along.

import type { DeviceId, Task, TaskId } from "../bindings";

import type { TaskDraft } from "./draft";

/** What an editor holds. */
export type TaskForm = {
	readonly draft: TaskDraft;
	/** The home you picked, or null to go by the draft. */
	readonly picked: DeviceId | null;
	/** Whether its webhook takes requests. */
	readonly listen: boolean;
};

export type UnsavedTasks = {
	/**
	 * What you left in the editor of `saved`, or of a new task for null. An
	 * edit of a task that has changed since is gone, as saving it would put
	 * the old one back.
	 */
	readonly find: (saved: Task | null) => TaskForm | null;
	readonly keep: (saved: Task | null, form: TaskForm) => void;
	readonly forget: (saved: Task | null) => void;
};

/** The parts of a task its editor changes, to compare. */
const edited = (task: Task | null): string =>
	JSON.stringify(task && [task.name, task.prompt, task.trigger, task.target, task.check ?? null]);

/** None yet. */
export const createUnsavedTasks = (): UnsavedTasks => {
	const forms = new Map<TaskId | null, TaskForm>();
	const keyOf = (saved: Task | null) => saved?.id ?? null;
	return {
		find: (saved) => {
			const form = forms.get(keyOf(saved));
			return form && edited(form.draft.saved) === edited(saved) ? form : null;
		},
		keep: (saved, form) =>
			void forms.set(keyOf(saved), { ...form, draft: { ...form.draft, secret: "" } }),
		forget: (saved) => void forms.delete(keyOf(saved)),
	};
};
