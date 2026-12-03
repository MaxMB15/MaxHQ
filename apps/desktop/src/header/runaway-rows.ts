// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bell's rows for runaway processes: one for each process an agent's
// `maxd` reports as a runaway that nobody cleared, saying what the agent's
// card says. They go with Mark all as read, Clear and Dismiss like the
// other Now rows, on every device: `maxd` keeps the clear for as long as
// the process runs away, and a new runaway shows again. The agent keeps its
// card until you Stop the process or Let it run.

import { useCallback, useMemo } from "react";

import { clearRunawaysFor } from "@maxhq/shared/agent-limits/actions";
import { type OpenRunaway, openRunaways, runawayText } from "@maxhq/shared/agent-limits/usage";
import type { Timestamp } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { t } from "@maxhq/shared/i18n";
import type { InboxRow } from "@maxhq/shared/notices/inbox";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";

/** The start of a runaway row's key, which tells it from a notice's. */
const RUNAWAY_ROW = "runaway:";

/** Whether `row` is about a runaway, not a notice. */
export const isRunawayRow = (row: Pick<InboxRow, "key">): boolean =>
	row.key.startsWith(RUNAWAY_ROW);

/** A Now row for each runaway the agents in `view` report that nobody cleared, newest first. */
export const runawayRows = (view: ViewState, now: Timestamp): InboxRow[] =>
	openRunaways(view).flatMap(({ key, agent: id, runaway }): InboxRow[] => {
		const agent = view.tables.agent.get(id);
		if (!agent?.usage) return [];
		const workspace = view.tables.workspace.get(agent.workspace);
		const device = workspace?.device ?? "";
		const project = workspace?.project ? view.tables.project.get(workspace.project) : undefined;
		const waiting = (view.tables.device.get(device)?.limits?.waiting ?? 0) > 0;
		const { title, body } = runawayText(agent.title, agent.usage, runaway, now, waiting);
		return [
			{
				key: `${RUNAWAY_ROW}${key}`,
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

/** The runaways that `rows` stand for, leaving out the notices' rows. */
export const runawaysOf = (view: ViewState, rows: readonly InboxRow[]): OpenRunaway[] => {
	const keys = new Set(rows.filter(isRunawayRow).map((row) => row.key));
	return openRunaways(view).filter(({ key }) => keys.has(`${RUNAWAY_ROW}${key}`));
};

/**
 * The runaway rows and how to clear some. A row goes once its device
 * shows the clear, on every device at once.
 */
export const useRunawayRows = (
	view: ViewState,
	now: Timestamp,
	source: Pick<DataSource, "clearRunaway">
) => {
	const rows = useMemo(() => runawayRows(view, now), [view, now]);
	const clear = useCallback(
		(gone: readonly InboxRow[]) => {
			void clearRunawaysFor(source, runawaysOf(view, gone)).then((why) => {
				if (why) console.warn("Couldn't clear a runaway", why);
			});
		},
		[view, source]
	);
	return { rows, clear };
};
