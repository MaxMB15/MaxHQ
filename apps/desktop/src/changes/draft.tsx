// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Draft button of the commit and the pull request form. The first click
// asks once who should write. The text then comes into the field as if you
// had typed it: you can change it, undo brings back your own words, and
// typing stops a draft that's on its way.

import { PenLine, Undo2, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";

import { Spinner } from "@/agent-view/icons";
import { useTimeline } from "@/agent-view/use-timeline";
import { useServices } from "@/app/services";
import { Button, IconButton } from "@/components/ui/button";
import { type SuggestionModel, useComposerNative } from "@/composer/native";
import { cn } from "@/lib/utils";
import type { AgentId, Changes, ModelState } from "@maxhq/shared/bindings";
import type { DraftKind } from "@maxhq/shared/changes/drafting/prompt";
import { createDrafter, type DraftField } from "@maxhq/shared/changes/drafting/run";
import { lastWordsOf } from "@maxhq/shared/changes/drafting/said";
import { writeDraft } from "@maxhq/shared/changes/drafting/write";
import {
	type DraftBy,
	draftsBlocked,
	sameBy,
	type WriterChoice,
	writerChoices,
} from "@maxhq/shared/changes/drafting/writers";
import { useI18n } from "@maxhq/shared/i18n";

import { draftByPref } from "./draft-pref";
import { trustOf } from "./state";

/** What a form's drafts are written from. */
type DraftWork = {
	readonly agent: AgentId;
	readonly kind: DraftKind;
	readonly changes: Changes;
	/** The ticked files of a commit. */
	readonly picked: ReadonlySet<string>;
	/** The branch a pull request goes into. */
	readonly base: string | null;
	/** Its description as it stands. */
	readonly body: string;
};

const NOTHING: ReadonlySet<string> = new Set();

/** Where this computer's own model stands. Asking loads it, so only a click does. */
const stateOf = (model: SuggestionModel | undefined): Promise<ModelState | null> =>
	model
		? model.supported().then(
				(yes) => (yes ? model.state() : "none"),
				() => "none" as const
			)
		: Promise.resolve(null);

/** The drafts of one form. `field` keeps its identity while the form is for the same agent. */
export const useDraft = (
	{
		agent,
		kind,
		changes,
		picked = NOTHING,
		base = null,
		body = "",
	}: Partial<DraftWork> & Pick<DraftWork, "agent" | "kind" | "changes">,
	field: DraftField
) => {
	const services = useServices();
	const { model } = useComposerNative();
	const timeline = useTimeline(agent);
	const by = draftByPref.use(services);
	const drafter = useMemo(() => createDrafter(field), [field]);
	useEffect(() => drafter.dispose, [drafter]);
	const state = useStore(drafter.store);
	/** Everyone who could write while you're asked, and what's wrong with your pick. */
	const [asking, setAsking] = useState<{
		readonly choices: readonly WriterChoice[];
		readonly why: string | null;
	} | null>(null);
	const [blocked, setBlocked] = useState<string | null>(null);

	const start = async (pick: DraftBy) => {
		const view = services.view.getState().view;
		const cannot = draftsBlocked(view, agent);
		setBlocked(cannot);
		if (cannot !== null) return;
		const choices = writerChoices(view, agent, await stateOf(model));
		const choice = choices.find((one) => sameBy(one.by, pick));
		if (!choice?.writer) return setAsking({ choices, why: choice?.why ?? null });
		setAsking(null);
		const { writer } = choice;
		drafter.start((before, again) =>
			writeDraft(
				{
					ask: (read) => services.source.readChanges(agent, read),
					trust: trustOf(services, agent),
					write: services.source.writeDraft,
					computer: model?.draft,
				},
				{
					kind,
					writer,
					changes,
					picked,
					base,
					body,
					said: lastWordsOf(timeline.store.getState()),
					before,
					again,
				}
			)
		);
	};

	return {
		state,
		asking,
		why: blocked ?? state.why,
		write: () => void (state.writing ? drafter.typed() : start(by)),
		pick: (next: DraftBy) => {
			draftByPref.set(services, next);
			void start(next);
		},
		change: () =>
			void stateOf(model).then((computer) =>
				setAsking({
					choices: writerChoices(services.view.getState().view, agent, computer),
					why: null,
				})
			),
		close: () => setAsking(null),
		typed: drafter.typed,
		undo: drafter.undo,
		use: drafter.use,
		/** The undo key, while a draft stands in the field as it was written. */
		onKeyDown: (event: KeyboardEvent): boolean => {
			const key = event.key.toLowerCase() === "z" && !event.shiftKey && !event.altKey;
			if (!key || !(event.metaKey || event.ctrlKey) || !drafter.undo()) return false;
			event.preventDefault();
			event.stopPropagation();
			return true;
		},
	};
};

export type Draft = ReturnType<typeof useDraft>;

/** Draft and Undo, for a corner of the field. */
export const DraftButtons = ({
	draft,
	label,
	onWrite,
	disabled = false,
	className,
}: {
	draft: Draft;
	label: string;
	/** Comes before a draft is asked for. */
	onWrite?: () => void;
	disabled?: boolean;
	className?: string;
}) => {
	const { t } = useI18n();
	const { writing, undoes } = draft.state;
	return (
		<span className={cn("flex items-center gap-1", className)}>
			{undoes && !writing ? (
				<Button size="sm" tone="ghost" onClick={() => draft.undo()}>
					<Undo2 aria-hidden size={11} strokeWidth={2.2} />
					{t("Undo")}
				</Button>
			) : null}
			<Button
				size="sm"
				disabled={disabled}
				title={
					writing
						? undefined
						: t("Writes a text you can change. Nothing is sent or committed.")
				}
				onClick={() => {
					onWrite?.();
					draft.write();
				}}
			>
				{writing ? (
					<Spinner size={11} />
				) : (
					<PenLine aria-hidden size={11} strokeWidth={2.2} />
				)}
				{writing ? t("Stop") : undoes ? t("Try again") : label}
			</Button>
		</span>
	);
};

/** Who should write, asked once, or why no draft came. */
export const DraftNote = ({ draft }: { draft: Draft }) => {
	const { t } = useI18n();
	const { asking, why } = draft;
	const title = t("Who should write drafts?");
	if (asking === null)
		return (
			<p role="status" className="text-[11.5px] text-secondary-foreground empty:hidden">
				{draft.state.writing ? (
					<span className="sr-only">{t("Writing a draft…")}</span>
				) : why === null ? null : (
					<>
						{why}{" "}
						<button
							type="button"
							onClick={draft.change}
							className="cursor-pointer rounded-[4px] font-medium text-primary hover:underline"
						>
							{t("Pick another writer")}
						</button>
					</>
				)}
			</p>
		);
	return (
		<div
			role="group"
			aria-label={title}
			className="flex flex-col gap-1.5 rounded-[8px] border border-border bg-subpanel p-2"
		>
			<div className="flex items-center gap-2 text-[12px] font-[600] text-foreground">
				<span className="min-w-0 flex-1">{title}</span>
				<IconButton icon={X} label={t("Not now")} onClick={draft.close} />
			</div>
			{asking.why === null ? null : (
				<p className="text-[11.5px] text-secondary-foreground">{asking.why}</p>
			)}
			{asking.choices.map((choice, at) => (
				<button
					key={choice.name + choice.by.kind + at}
					type="button"
					disabled={choice.writer === null}
					onClick={() => draft.pick(choice.by)}
					className="flex flex-col rounded-[6px] border border-border px-2 py-1.5 text-left enabled:cursor-pointer enabled:hover:bg-accent disabled:opacity-60"
				>
					<span className="text-[12px] text-foreground">
						{choice.name}
						{choice.recommended && choice.writer !== null ? (
							<span className="text-muted-foreground"> · {t("Recommended")}</span>
						) : null}
					</span>
					<span className="text-[11.5px] text-muted-foreground">
						{choice.why ?? choice.note}
					</span>
				</button>
			))}
			<p className="text-[11px] text-muted-foreground">
				{t("Asked once. Settings, Composer changes it.")}
			</p>
		</div>
	);
};
