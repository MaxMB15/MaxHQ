// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The end of a turn: how long it worked, and how many files its edit tools
// edited, which opens to the files with their diffs. Some turns end without
// a summary, such as one you stopped or any of Cursor's, so the files then
// get a line of their own under the turn's last item.

import { ChevronDown, ChevronRight, FileDiff } from "lucide-react";
import { type ReactNode, useCallback } from "react";
import { useStore } from "zustand";

import { useServices, useView } from "@/app/services";
import { panesOf } from "@/layout/panes";
import { useRow } from "@maxhq/shared/agent-view/context";
import { useKept } from "@maxhq/shared/agent-view/kept";
import type { ItemId } from "@maxhq/shared/bindings";
import { canStop, turnOf } from "@maxhq/shared/composer/send";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { turnSummaryText } from "@maxhq/shared/agent-view/format";
import { countsLabel } from "@maxhq/shared/timeline/diff";
import { editedText, type TurnEdits, turnEditsAt } from "@maxhq/shared/timeline/turn-edits";

import { turnEditsPref } from "../turn-edits-pref";
import { Divider } from "./notices";
import { Counts, FileEditRow } from "./tools";
import type { ItemOf } from "./types";

// What the turn whose line goes at this row edited, unless the setting hides it.
const useTurnEdits = (id: ItemId): TurnEdits | null => {
	const { timeline } = useRow();
	const shown = turnEditsPref.use(useServices());
	return useStore(
		timeline,
		useCallback((s) => (shown ? turnEditsAt(s, id) : null), [shown, id])
	);
};

// The files, each opening to its edits, and the way to the Changes pane. A
// sub-agent that finished has no pane of its own anymore.
const Files = ({ edits, id }: { edits: TurnEdits; id: string }) => {
	useI18n();
	const services = useServices();
	const { agent } = useRow();
	const listed = useView((s) => s.view.tables.agent.has(agent));
	return (
		<div className="flex flex-col gap-px pt-1">
			{edits.files.map(({ edit, edits: each }) => (
				<FileEditRow
					key={edit.path}
					id={`${id}:${edit.path}`}
					status="completed"
					edit={edit}
					edits={each}
					since={null}
				/>
			))}
			{listed ? (
				<button
					type="button"
					onClick={() => panesOf(services).openChanges(agent)}
					className="flex h-[26px] cursor-pointer items-center gap-2 self-start rounded-md pr-2 pl-1.5 text-[12.5px] text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<FileDiff size={14} strokeWidth={1.9} aria-hidden className="shrink-0" />
					{translate("Show changes")}
				</button>
			) : null}
		</div>
	);
};

// The line with the files at its end, if the turn edited any.
const TurnLine = ({ edits, children }: { edits: TurnEdits | null; children?: ReactNode }) => {
	useI18n();
	const { agent } = useRow();
	const id = `turn-edits:${agent}:${edits?.key ?? ""}`;
	const [open, setOpen] = useKept(id, false);
	if (!edits) return <Divider icon={null}>{children}</Divider>;
	const text = editedText(edits);
	const Chevron = open ? ChevronDown : ChevronRight;
	return (
		<div>
			<Divider
				icon={null}
				after={
					<>
						{children ? <span aria-hidden>·</span> : null}
						<button
							type="button"
							aria-expanded={open}
							aria-label={`${text}, ${countsLabel(edits.additions, edits.deletions)}`}
							onClick={() => setOpen(!open)}
							className="hit inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-sm hover:text-foreground"
						>
							{text}
							<Counts edit={edits} />
							<Chevron size={10} strokeWidth={2.4} aria-hidden className="shrink-0" />
						</button>
					</>
				}
			>
				{children}
			</Divider>
			{open ? <Files edits={edits} id={id} /> : null}
		</div>
	);
};

/**
 * The line that ends a turn. With `told`, the line its steps folded into
 * already says how long it took, and nothing shows when that was all.
 */
export const TurnSummaryRow = ({
	item,
	told = false,
}: {
	item: ItemOf<"turn_summary">;
	told?: boolean;
}) => {
	useI18n();
	const edits = useTurnEdits(item.id);
	const text = turnSummaryText(item, told);
	if (!edits && text === "") return null;
	// Keyed, so what's open is read for the turn once its edits are in.
	return (
		<TurnLine key={edits?.key ?? ""} edits={edits}>
			{text}
		</TurnLine>
	);
};

// The files' own line, once the agent has stopped working.
const OnceIdle = ({ edits }: { edits: TurnEdits }) => {
	const { agent } = useRow();
	const working = useView((s) => {
		const activity = s.view.tables.agent.get(agent)?.activity;
		return activity !== undefined && canStop(turnOf(activity));
	});
	return working ? null : <OwnLine edits={edits} />;
};

const OwnLine = ({ edits }: { edits: TurnEdits }) => (
	<div className="pt-2.5">
		<TurnLine key={edits.key} edits={edits} />
	</div>
);

/** The files a turn without a summary edited, under its last item. Nothing under any other. */
export const TurnEnd = ({ id }: { id: ItemId }) => {
	const edits = useTurnEdits(id);
	if (!edits) return null;
	return edits.ended ? <OwnLine edits={edits} /> : <OnceIdle edits={edits} />;
};
