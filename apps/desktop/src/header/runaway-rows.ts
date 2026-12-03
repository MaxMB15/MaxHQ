// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bell's rows for runaway processes: one for each process an agent's
// `maxd` reports as a runaway, saying what the agent's card says. They go
// with Mark all as read, Clear and Dismiss like the other Now rows, but
// only on this Mac: `maxd` keeps no clear for them, so which ones you
// cleared lives in localStorage, and a process that runs away again after
// it was cleared, a new one, shows again. The agent keeps its card until
// you Stop the process or Let it run.

import { useCallback, useMemo, useState } from "react";

import { openRunaways, runawayText } from "@maxhq/shared/agent-limits/usage";
import type { Timestamp } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";
import type { InboxRow } from "@maxhq/shared/notices/inbox";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";

/** The storage key for the runaways cleared on this Mac. */
export const RUNAWAYS_CLEARED_KEY = "maxhq.runaways-cleared";

/** The start of a runaway row's key, which tells it from a notice's. */
const RUNAWAY_ROW = "runaway:";

/** Whether `row` is about a runaway, not a notice. */
export const isRunawayRow = (row: Pick<InboxRow, "key">): boolean =>
	row.key.startsWith(RUNAWAY_ROW);

const NONE: ReadonlySet<string> = new Set();

/** Reads the saved cleared rows, keeping only strings. */
export const readCleared = (raw: string | null): ReadonlySet<string> => {
	if (raw === null) return NONE;
	try {
		const saved: unknown = JSON.parse(raw);
		return Array.isArray(saved)
			? new Set(saved.filter((key): key is string => typeof key === "string"))
			: NONE;
	} catch {
		return NONE;
	}
};

const loadCleared = (): ReadonlySet<string> => {
	try {
		return readCleared(localStorage.getItem(RUNAWAYS_CLEARED_KEY));
	} catch {
		return NONE;
	}
};

const saveCleared = (cleared: ReadonlySet<string>): void => {
	try {
		localStorage.setItem(RUNAWAYS_CLEARED_KEY, JSON.stringify([...cleared]));
	} catch (error) {
		console.warn("Couldn't save the cleared runaways", error);
	}
};

/**
 * A Now row for each runaway the agents in `view` report that isn't in
 * `cleared`, newest first.
 */
export const runawayRows = (
	view: ViewState,
	now: Timestamp,
	cleared: ReadonlySet<string>
): InboxRow[] =>
	openRunaways(view).flatMap(({ key, agent: id, runaway }): InboxRow[] => {
		const rowKey = `${RUNAWAY_ROW}${key}`;
		const agent = view.tables.agent.get(id);
		if (!agent?.usage || cleared.has(rowKey)) return [];
		const workspace = view.tables.workspace.get(agent.workspace);
		const device = workspace?.device ?? "";
		const project = workspace?.project ? view.tables.project.get(workspace.project) : undefined;
		const waiting = (view.tables.device.get(device)?.limits?.waiting ?? 0) > 0;
		const { title, body } = runawayText(agent.title, agent.usage, runaway, now, waiting);
		return [
			{
				key: rowKey,
				agent: id,
				title: title || t("This agent"),
				place: project?.name || deviceName(view, device),
				what: body,
				at: runaway.since,
				unread: true,
				dismissible: true,
				gone: false,
			},
		];
	});

/**
 * The runaway rows and how to clear some. A clear keeps only the rows
 * still open, so the saved list never outgrows them.
 */
export const useRunawayRows = (view: ViewState, now: Timestamp) => {
	const [cleared, setCleared] = useState(loadCleared);
	const rows = useMemo(() => runawayRows(view, now, cleared), [view, now, cleared]);
	const clear = useCallback(
		(gone: readonly InboxRow[]) => {
			const open = new Set(openRunaways(view).map(({ key }) => `${RUNAWAY_ROW}${key}`));
			const next = new Set(
				[...cleared, ...gone.filter(isRunawayRow).map((row) => row.key)].filter((key) =>
					open.has(key)
				)
			);
			saveCleared(next);
			setCleared(next);
		},
		[view, cleared]
	);
	return { rows, clear };
};
