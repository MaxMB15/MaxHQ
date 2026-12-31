// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bell's rows for runs that wait for your review: one for each open
// gate, oldest first, which the badge counts too. A row opens the gate's
// card. It stays until the run is reviewed, on GitHub or from its card, or
// you dismiss it.

import { t } from "../i18n";

import type { RunGateId, Timestamp } from "../bindings";
import type { InboxRow } from "../notices/inbox";
import type { ViewState } from "../view/replica";
import { canDismissGate } from "./dismiss";
import { openRunGates, runGateCard } from "./gates";

/** The start of a gate row's key, which tells it from an agent's or a notice's. */
const RUN_GATE_ROW = "run-gate:";

/** The gate a bell row is about, or null for a row about something else. */
export const runGateOfRow = (row: Pick<InboxRow, "key">): RunGateId | null =>
	row.key.startsWith(RUN_GATE_ROW) ? row.key.slice(RUN_GATE_ROW.length) : null;

/** A Now row for each open gate, oldest first. */
export const runGateRows = (view: ViewState, now: Timestamp): InboxRow[] =>
	openRunGates(view).map((gate) => {
		const card = runGateCard(view, gate, now);
		return {
			key: `${RUN_GATE_ROW}${gate.id}`,
			agent: null,
			title: card.title,
			place: card.project ?? card.repo,
			what:
				gate.kind === "manual_job"
					? t("Waits for you to run it")
					: t("Waits for your review · {{jobs}}", { jobs: card.jobsText }),
			at: gate.since,
			unread: true,
			dismissible: canDismissGate(view, gate),
			gone: false,
		};
	});
