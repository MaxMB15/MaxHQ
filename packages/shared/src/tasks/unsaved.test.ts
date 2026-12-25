// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { expect, it } from "vitest";

import type { Task } from "../bindings";
import { mockTasks } from "../data/mock-tasks";
import { mockEntities } from "../data/mock-view";
import { NOW } from "../test/build";
import { applySnapshot } from "../view/replica";

import { emptyDraft, taskToDraft } from "./draft";
import { createUnsavedTasks, type TaskForm } from "./unsaved";

const sample = mockTasks({ now: () => NOW });
const view = applySnapshot({ seq: 1, entities: [...mockEntities(NOW), ...sample.entities()] });
const task = sample.entities().flatMap((e) => (e.entity === "device_tasks" ? e.tasks : []))[0]!;

const typed = (over: Partial<TaskForm["draft"]>, saved: Task | null = null): TaskForm => ({
	draft: { ...(saved ? taskToDraft(view, saved) : emptyDraft()), ...over },
	picked: "device-devbox",
	listen: false,
});

it("gives back what you left in a new task, but never its signing secret", () => {
	const unsaved = createUnsavedTasks();
	unsaved.keep(null, typed({ prompt: "Check the queue", secret: "s3cret" }));
	expect(unsaved.find(null)).toMatchObject({
		draft: { prompt: "Check the queue", secret: "" },
		picked: "device-devbox",
		listen: false,
	});
	expect(unsaved.find(task)).toBeNull();
	unsaved.forget(null);
	expect(unsaved.find(null)).toBeNull();
});

it("keeps an edit through the task's runs, but not once the task itself changed", () => {
	const unsaved = createUnsavedTasks();
	unsaved.keep(task, typed({ name: "Nightly, again" }, task));
	expect(unsaved.find({ ...task, next_run: 1_000 })?.draft.name).toBe("Nightly, again");
	expect(unsaved.find({ ...task, prompt: "Something else" })).toBeNull();
	// Saving over a check someone changed meanwhile would put the old command back.
	expect(unsaved.find({ ...task, check: { command: "true", minutes: 5 } })).toBeNull();
});
