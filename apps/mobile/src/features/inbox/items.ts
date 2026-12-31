// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent list's entries, top to bottom: what waits for an answer, the
// search, then each group under its heading with its notes, its runs and its
// agents, one row that holds the other places agents ran in, and the shelves
// at the end. The screen draws one row for each.

import { t } from "@maxhq/shared/i18n";

import type {
	Admission,
	NodeStatus,
	Project,
	RunGate,
	RunReview,
	ProjectId,
	SkillProposal,
} from "@maxhq/shared/bindings";
import { skillProposals } from "@maxhq/shared/skills/library";
import { openAdmissions } from "@maxhq/shared/ui/admission";
import { addedLine } from "@maxhq/shared/ui/hide-project";
import { OTHER_PLACES } from "@maxhq/shared/ui/rows";
import { openRunReviews } from "@maxhq/shared/run-gates/answer";
import { dismissedRunGates, openRunGates } from "@maxhq/shared/run-gates/gates";
import { inboxList, type InboxRow } from "@maxhq/shared/view/inbox-list";
import { notesEntry, remoteNotesReach } from "@maxhq/shared/view/notes";
import type { ViewState } from "@maxhq/shared/view/replica";
import { type NeedsYouItem } from "@maxhq/shared/view/select";
import { projectRuns } from "@maxhq/shared/workflow/select";

import { gateKey } from "../attention/run-gate-focus";
import { workflowsEntry } from "../workflow/runs";

/** One entry of the list, top to bottom. */
export type InboxItem =
	| { readonly kind: "admission"; readonly key: string; readonly admission: Admission }
	| { readonly kind: "gate"; readonly key: string; readonly gate: RunGate }
	| { readonly kind: "review"; readonly key: string; readonly review: RunReview }
	| {
			/** The line the runs you dismissed fold under, while they still wait. */
			readonly kind: "dismissed";
			readonly key: string;
			readonly count: number;
			readonly open: boolean;
	  }
	| {
			readonly kind: "needs";
			readonly key: string;
			readonly items: readonly NeedsYouItem[];
			/** The actions you put off with Later, folded under one line. */
			readonly later: readonly NeedsYouItem[];
	  }
	| {
			readonly kind: "skills";
			readonly key: string;
			readonly proposals: readonly SkillProposal[];
	  }
	| { readonly kind: "filter"; readonly key: string }
	| {
			readonly kind: "group";
			readonly key: string;
			readonly name: string;
			readonly count: number;
			readonly open: boolean;
			/** The group's project, for its menu; null for a shelf or a group with none. */
			readonly project: Project | null;
			/** Whether you hid the project, which shows while an agent calls it back. */
			readonly hidden: boolean;
			/** Whether it's one of the other places rather than a project of yours. */
			readonly other: boolean;
	  }
	| {
			readonly kind: "added";
			readonly key: string;
			readonly project: Project;
			/** Who added it for you, such as "Added by Release checklist". */
			readonly line: string;
	  }
	| {
			readonly kind: "others";
			readonly key: string;
			/** How many places it holds, and how many agents there work or need you. */
			readonly count: number;
			readonly working: number;
			readonly open: boolean;
	  }
	| { readonly kind: "row"; readonly key: string; readonly row: InboxRow }
	| {
			readonly kind: "notes";
			readonly key: string;
			readonly project: ProjectId;
			/** How many live notes it has. */
			readonly count: number;
			/** Whether a new note can be made. */
			readonly writable: boolean;
	  }
	| {
			readonly kind: "workflows";
			readonly key: string;
			readonly project: ProjectId;
			/** How many runs it has. */
			readonly count: number;
			/** Its liveliest run's state, or null once that's done. */
			readonly status: NodeStatus | null;
	  }
	| {
			readonly kind: "more";
			readonly key: string;
			/** The group it opens, or "settled". */
			readonly of: string;
			readonly label: string;
			readonly open: boolean;
	  }
	| { readonly kind: "hidden"; readonly key: string; readonly projects: readonly Project[] }
	| { readonly kind: "empty"; readonly key: string };

/** The key of the entry that opens the settled agents. */
export const SETTLED = "settled";

/** The key of the entry that opens the runs you dismissed. */
export const DISMISSED = "dismissed-runs";

/**
 * The list's entries: the groups you closed show only their heading,
 * unless the filter has words, which opens them all.
 */
export const inboxItems = (
	view: ViewState,
	now: number,
	closed: ReadonlySet<string>,
	shown: ReadonlySet<string>,
	options: { readonly workingShelf: boolean; readonly words: readonly string[] }
): InboxItem[] => {
	const list = inboxList(view, now, options);
	const filtering = options.words.length > 0;
	const items: InboxItem[] = [];
	for (const admission of openAdmissions(view)) {
		items.push({ kind: "admission", key: `a:${admission.id}`, admission });
	}
	for (const gate of openRunGates(view)) {
		items.push({ kind: "gate", key: gateKey(gate.id), gate });
	}
	for (const review of openRunReviews(view)) {
		items.push({ kind: "review", key: `review:${review.id}`, review });
	}
	if (list.waiting.length + list.later.length > 0)
		items.push({ kind: "needs", key: "needs", items: list.waiting, later: list.later });
	const dismissed = dismissedRunGates(view);
	if (dismissed.length > 0) {
		const open = shown.has(DISMISSED);
		items.push({ kind: "dismissed", key: DISMISSED, count: dismissed.length, open });
		if (open) {
			for (const gate of dismissed) items.push({ kind: "gate", key: gateKey(gate.id), gate });
		}
	}
	const proposals = skillProposals(view);
	if (proposals.length > 0) items.push({ kind: "skills", key: "skills", proposals });
	if (filtering || view.tables.agent.size > 0) items.push({ kind: "filter", key: "filter" });
	const before = items.length;
	const group = (
		key: string,
		name: string,
		rows: readonly InboxRow[],
		older: readonly InboxRow[],
		project: ProjectId | null = null,
		hidden = false,
		other = false
	) => {
		const notes = project ? notesEntry(view, project, remoteNotesReach(view, project)) : null;
		const runs = project ? projectRuns(view, project) : [];
		if (rows.length + older.length === 0 && !notes && runs.length === 0) return;
		const open = filtering || !closed.has(key);
		items.push({
			kind: "group",
			key: `g:${key}`,
			name,
			count: rows.length + older.length,
			open,
			project: project ? (view.tables.project.get(project) ?? null) : null,
			hidden,
			other,
		});
		if (!open) return;
		const line = project && !other ? addedLine(view, project, now) : null;
		const added = project && line ? view.tables.project.get(project) : undefined;
		if (added && line) items.push({ kind: "added", key: `added:${key}`, project: added, line });
		if (project && notes) items.push({ kind: "notes", key: `n:${key}`, project, ...notes });
		if (project && runs.length > 0) {
			items.push({ kind: "workflows", key: `w:${key}`, project, ...workflowsEntry(runs) });
		}
		for (const row of rows) items.push({ kind: "row", key: row.agent.id, row });
		if (older.length > 0) {
			const more = shown.has(key);
			items.push({
				kind: "more",
				key: `o:${key}`,
				of: key,
				label: more ? t("Hide older") : t("{{count}} older", { count: older.length }),
				open: more,
			});
			if (more) for (const row of older) items.push({ kind: "row", key: row.agent.id, row });
		}
	};
	group("pinned", t("Pinned"), list.pinned, []);
	for (const g of list.groups) group(g.key, g.name, g.rows, g.older, g.project, g.hidden);
	if (list.others.length > 0) {
		const open = filtering || shown.has(OTHER_PLACES);
		items.push({
			kind: "others",
			key: OTHER_PLACES,
			count: list.others.length,
			working: list.othersWorking,
			open,
		});
		if (open) {
			for (const g of list.others)
				group(g.key, g.name, g.rows, g.older, g.project, g.hidden, true);
		}
	}
	if (list.hidden.length > 0) {
		items.push({ kind: "hidden", key: "hidden", projects: list.hidden });
	}
	group("working", t("Working"), list.working, []);
	group(
		"snoozed",
		t("Snoozed"),
		list.snoozed.map((agent) => ({ agent, level: 0 })),
		[]
	);
	if (list.settled.length > 0) {
		const more = shown.has(SETTLED);
		items.push({
			kind: "more",
			key: "settled",
			of: SETTLED,
			label: t("{{count}} settled", { count: list.settled.length }),
			open: more,
		});
		if (more) {
			for (const agent of list.settled) {
				items.push({ kind: "row", key: agent.id, row: { agent, level: 0 } });
			}
		}
	}
	if (filtering && items.length === before) items.push({ kind: "empty", key: "empty" });
	return items;
};
