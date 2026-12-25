// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The New agent form's state, which the desktop's dialog and the phone's
// sheet draw: what you picked, the device the balancer picked until you do,
// what starting would send, and the start itself. What you left open comes
// from the last start there, and what you typed waits as a draft when you
// close the form without starting.

import { useCallback, useEffect, useMemo, useState } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";

import type {
	AgentId,
	AgentSpec,
	DeviceId,
	PermissionMode,
	ProjectId,
	WorkspaceId,
} from "../bindings";
import type { KeptTrust } from "../changes/reader";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import { useNow } from "../lib/clock";
import type { StoredValue } from "../lib/kept-pref";
import type { AgreedMode } from "../settings/auto-mode";
import type { ViewState } from "../view/replica";
import { isSampleFolder } from "../tour/sample";
import { deviceName } from "../view/select";

import { DEFAULT_EFFORT, effortOptions, effortToSend, withEffort } from "./effort";
import { type LastStarts, withPlacePicks, withProjectPicks, withStart } from "./last-starts";
import {
	balanceCandidates,
	balanceNote,
	type Choices,
	openingChoices,
	pickBalanced,
	resolve,
} from "./spec";
import { modeNote, startNewAgent, useLoads } from "./start";
import { usePick, useWorktreeForm } from "./use-worktree";
import { worktreeTrustQuestion } from "./worktree";

/** A form you closed without starting: what it held, and the project it was opened for. */
export type FormDraft = { readonly project: ProjectId | null; readonly choices: Choices };

/** Where the draft waits while the app runs, or null when there's none. */
export type FormDrafts = StoreApi<{ readonly draft: FormDraft | null }>;

/** No draft yet. */
export const createFormDrafts = (): FormDrafts => createStore(() => ({ draft: null }));

/**
 * What the form opens with for `project`: the draft as you left it. One you
 * left for another project gives its title and first message, and the rest
 * starts over here.
 */
export const reopenedChoices = (
	view: ViewState,
	project: ProjectId | null,
	draft: FormDraft | null
): Choices => {
	if (draft?.project === project) return draft.choices;
	const { title = "", first = "" } = draft?.choices ?? {};
	return { ...openingChoices(view, project), title, first };
};

/** A question that shows the lines it's about. */
export type LinesQuestion = {
	readonly title: string;
	readonly detail: string;
	readonly action: string;
	readonly lines: {
		readonly label: string;
		readonly items: readonly string[];
		readonly note: string;
	};
};

/** What a start needs of the app that draws the form. */
export type StartWith = {
	/** The Auto check on `device`, with the mode it settles on. */
	readonly agree: (mode: PermissionMode, device: DeviceId) => Promise<AgreedMode>;
	/** Anything to send before the agent, such as the project's first settings. */
	readonly before?: (spec: AgentSpec) => Promise<void>;
	/** Where your yes to a repository's own git settings is kept, by its checkout. */
	readonly trustOf: (checkout: () => WorkspaceId | undefined) => KeptTrust;
	/** Asks a question, and gives whether you said yes. */
	readonly ask: (question: LinesQuestion) => Promise<boolean>;
};

/** What the form opens with, and what it needs of the app. */
export type NewAgentFormOf = {
	readonly source: DataSource;
	readonly view: ViewState;
	/** The project it was opened for, or null for none. */
	readonly project: ProjectId | null;
	/** Where what you typed waits when you close the form. */
	readonly drafts: FormDrafts;
	/** The last starts, kept with the app. */
	readonly starts: StoredValue<LastStarts>;
};

/** The form for a new agent. */
export const useNewAgentForm = ({ source, view, project, drafts, starts }: NewAgentFormOf) => {
	const now = useNow(30_000);
	const [choices, setChoices] = useState<Choices>(() =>
		reopenedChoices(view, project, drafts.getState().draft)
	);
	const [last] = useState(starts.load);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);

	// Only a form you changed leaves a draft.
	const [opened] = useState(() => openingChoices(view, project));
	const changed = (Object.keys(opened) as (keyof Choices)[]).some(
		(part) => choices[part] !== opened[part]
	);
	useEffect(
		() => drafts.setState({ draft: changed ? { project, choices } : null }),
		[drafts, changed, project, choices]
	);

	const open = useMemo(() => withProjectPicks(view, choices, last), [view, choices, last]);
	const candidates = useMemo(() => balanceCandidates(view, open), [view, open]);
	const loads = useLoads(source, candidates);
	// The clock here moves every 30 seconds, so a sample just in counts as now.
	const balanced = useMemo(
		() =>
			pickBalanced(
				view,
				candidates,
				loads,
				Math.max(now, ...loads.map((l) => l.received_at))
			),
		[view, candidates, loads, now]
	);
	const filled = useMemo(
		() => withPlacePicks(view, open, last, balanced),
		[view, open, last, balanced]
	);
	const resolved = resolve(view, filled, balanced);
	const { device } = resolved;
	const { at, folder, tree, plan, makesTree } = useWorktreeForm(
		source,
		view,
		filled,
		resolved,
		balanced
	);
	const efforts = effortOptions(view, resolved);
	const level = effortToSend(efforts, filled.effort);

	const change = usePick(view, balanced, last, setChoices);
	const pick = useCallback(
		(patch: Partial<Choices>) => {
			change(patch);
			setFailure(null);
		},
		[change]
	);

	/** Starts the agent, and gives its ID once it did. What went wrong shows in `status`. */
	const start = async ({ agree, before, trustOf, ask }: StartWith): Promise<AgentId | null> => {
		if (!plan.ok || busy || !device) return null;
		setBusy(true);
		setFailure(null);
		// An Auto you didn't pick, as the device's default, asks first.
		const outcome = await startNewAgent(withEffort(plan.spec, level), resolved.mode, {
			agree: (mode) => agree(mode, device),
			before,
			start: (spec) => source.startAgent(spec),
			trust: {
				kept: trustOf(() => folder?.id),
				ask: (settings) => {
					const asks = worktreeTrustQuestion(deviceName(view, device));
					return ask({
						title: asks.title,
						detail: asks.detail,
						action: asks.action,
						lines: { label: asks.settings, items: settings, note: asks.again },
					});
				},
			},
		});
		// It stays busy, since the form goes once its agent shows.
		if ("agent" in outcome) {
			drafts.setState({ draft: null });
			// Read again, since another window can have started one meanwhile.
			// The tour picked what its agent runs as, so that says nothing of
			// how you like yours.
			if (!isSampleFolder(resolved.path))
				starts.save(withStart(starts.load(), filled, resolved));
			return outcome.agent;
		}
		setFailure(outcome.failure);
		setBusy(false);
		return null;
	};

	return {
		now,
		/** What you picked, with what the last start fills in. */
		choices: filled,
		resolved,
		pick,
		/** Says why the agent goes on the device it does, while the balancer picks. */
		placeNote:
			resolved.balanced && device
				? `${balanceNote(view, device)}${t(". Pick a place to choose yourself.")}`
				: null,
		/** Says where the mode came from until you pick one. */
		modeNote: modeNote(view, choices, resolved, filled.mode),
		/** The effort levels to pick from, none where the login takes no level. */
		efforts,
		/** The level picked, or `DEFAULT_EFFORT`. */
		effort: level ?? DEFAULT_EFFORT,
		/** Whether you typed or picked anything since it opened empty. */
		changed,
		/** Starts the form over, and forgets the draft. */
		clear: () => {
			setChoices(opened);
			setFailure(null);
		},
		/** The folder a worktree would be made from, or null in a container. */
		at,
		/** That folder's workspace, when the app knows it. */
		folder,
		/** How the worktree switch shows. */
		tree,
		/** Whether it can start now. */
		ready: plan.ok && !busy,
		busy,
		/** Why it can't start or didn't, or that making a worktree takes a while. */
		status:
			failure ??
			(plan.ok
				? busy && makesTree
					? t("Making the worktree. A big repository takes a while.")
					: null
				: plan.reason),
		/** Whether `status` says a start failed. */
		failed: failure !== null,
		start,
	};
};
