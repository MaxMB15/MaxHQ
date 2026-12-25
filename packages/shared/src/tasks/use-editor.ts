// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The task editor's state, which the desktop's sheet and the phone's screen
// draw: the draft, the device it lives on, what the fields offer there, and
// saving, deleting and rotating the webhook's URL. That URL shows once,
// after the save that made it or a rotate. What you changed and didn't save
// waits for the next time the editor opens, when the app keeps it.

import { useEffect, useState } from "react";

import type { DeviceId, Task } from "../bindings";
import type { Note } from "../data/failure";
import type { DataSource } from "../data/source";
import { DEFAULT_GITLAB_SETTINGS, gitlabSettingsOf } from "../forge/gitlab-settings";
import { t } from "../i18n";
import { newUuid } from "../lib/uuid";
import { type Choices, resolve } from "../new-agent/spec";
import type { ViewState } from "../view/replica";

import { saveDraft, taskActions } from "./actions";
import { draftOn, taskChoices, type TaskDraft, taskModeNote, taskToDraft } from "./draft";
import {
	checkFolder,
	draftHome,
	freshBlock,
	githubRepos,
	gitlabProjects,
	sleepWarning,
	timerBlock,
} from "./place";
import type { TaskForm, UnsavedTasks } from "./unsaved";

/** What the editor opens on, and what it needs. */
export type TaskEditorOf = {
	readonly source: DataSource;
	readonly view: ViewState;
	/** The task to edit, as it was when the editor opened, or null for a new one. */
	readonly saved: Task | null;
	/** The device that task lives on, or the one you're looking at as you make one. */
	readonly on: DeviceId | null;
	/** Closes the editor, once a save or a delete went through. */
	readonly onDone: () => void;
	/** Where what you changed waits when the editor closes without a save. */
	readonly unsaved?: UnsavedTasks;
};

/** Edits a task, or makes a new one. */
export const useTaskEditor = ({ source, view, saved, on, onDone, unsaved }: TaskEditorOf) => {
	const hook = saved?.trigger.type === "hook" ? saved.trigger : null;
	const opened = (): TaskForm => ({
		draft: saved ? taskToDraft(view, saved) : draftOn(view, on),
		picked: saved ? on : null,
		listen: hook?.on ?? true,
	});
	const [left] = useState(() => unsaved?.find(saved) ?? null);
	const [form, setForm] = useState<TaskForm>(() => left ?? opened());
	const [changed, setChanged] = useState(left !== null);
	const { draft, picked, listen } = form;
	const [note, setNote] = useState<Note | null>(null);
	const [busy, setBusy] = useState(false);
	const [url, setUrl] = useState<string | null>(null);
	const [made, setMade] = useState(false);

	const home = picked ?? draftHome(view, draft);
	const actions = taskActions(source);

	// A new task that was saved without its secret is one to edit from now on.
	const waits = changed && (saved !== null || draft.saved === null);
	useEffect(() => {
		if (waits) unsaved?.keep(saved, form);
		else unsaved?.forget(saved);
	}, [form, saved, unsaved, waits]);
	const finished = () => {
		unsaved?.forget(saved);
		onDone();
	};

	const change = (patch: Partial<Omit<TaskForm, "draft">>) => {
		setForm((was) => ({ ...was, ...patch }));
		setChanged(true);
	};

	/** Changes the draft, which takes away what the last save said. */
	const edit = (patch: Partial<TaskDraft>) => {
		setForm((was) => ({ ...was, draft: { ...was.draft, ...patch } }));
		setChanged(true);
		setNote(null);
	};

	const timerBlocked = timerBlock(view, draft, home);

	const save = async () => {
		if (timerBlocked) return setNote({ text: timerBlocked, error: true });
		setBusy(true);
		setNote({ text: t("Saving"), error: false });
		try {
			const saving = await saveDraft(source, view, draft, home, listen, newUuid());
			if (saving.state === "refused") return setNote({ text: saving.reason, error: true });
			if (saving.state === "partly") {
				edit({ saved: saving.task, secret: "" });
				return setNote({ text: saving.reason, error: true });
			}
			if (saving.hookUrl === null) return finished();
			unsaved?.forget(saved);
			setUrl(saving.hookUrl);
			setMade(true);
		} finally {
			setBusy(false);
		}
	};

	const rotate = async () => {
		if (!saved) return;
		const failure = await actions.rotate(saved, setUrl);
		if (failure) setNote({ text: failure, error: true });
	};

	const remove = async () => {
		if (!saved) return;
		const failure = await actions.remove(saved);
		if (failure) return setNote({ text: failure, error: true });
		finished();
	};

	return {
		draft,
		edit,
		/** Whether you changed anything, now or before you last closed it. */
		changed,
		/** Starts over from the saved task, or from a blank one. */
		clear: () => {
			setForm(opened());
			setChanged(false);
			setNote(null);
		},
		/** The agent a new-agent task starts, made consistent with the view. */
		agent: resolve(view, taskChoices(view, draft.choices)),
		/** Says why that agent doesn't take its device's mode, if it doesn't. */
		modeNote: taskModeNote(view, draft.choices),
		/** Changes that agent. */
		pick: (patch: Partial<Choices>) => edit({ choices: { ...draft.choices, ...patch } }),
		/** The device it lives on, or null while none fits. */
		home,
		setHome: (device: DeviceId) => {
			change({ picked: device });
			setNote(null);
		},
		/** The home's webhook address, once it has one. */
		reach: home ? view.tables.device_tasks.get(home) : undefined,
		/** Why it may not run on time there. */
		warning: sleepWarning(view, draft.kind, home),
		/** Why the home can't run it once or check first, if it can't. */
		timerBlocked,
		/** The folder its check runs in, when that's known. */
		checkFolder: checkFolder(view, draft),
		/** Why the runs can't start the agent fresh, if they can't. */
		freshBlocked: draft.target === "agent" ? freshBlock(view, draft.agent, home) : null,
		/** The repositories and projects a forge's events can come from. */
		repos: [...new Set(githubRepos(view).map((g) => g.repo))],
		projects: gitlabProjects(view),
		/** How often the home asks GitLab for events. */
		gitlabMinutes: (home ? gitlabSettingsOf(view, home) : DEFAULT_GITLAB_SETTINGS)
			.events_minutes,
		/** The saved task's webhook, if that's what runs it. */
		hook,
		/** Whether its device holds a signing secret for it. */
		hasSecret: hook?.signature?.has_secret === true,
		/**
		 * The agent the saved task reaches, which stays a choice even when
		 * it's one an agent picked and the list leaves out.
		 */
		kept: saved?.target.type === "agent" ? saved.target.agent : null,
		/** Whether its webhook takes requests. */
		listen,
		setListen: (listen: boolean) => change({ listen }),
		/** How the save is going, or why something didn't go through. */
		note,
		busy,
		/** The webhook's URL, the one time it shows. */
		url,
		/** Whether the URL is a new webhook's, which shows in the editor's place. */
		made,
		save,
		rotate,
		remove,
	};
};
