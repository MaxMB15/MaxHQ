// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The dialog "Edit from here" opens, from a message or the command palette.
// It asks maxd what taking the agent back there would do and says it: what
// goes, which files go back, what the agent did that stays, with each kind's
// list a click away, and what still runs. A refusal shows in its place.
// Saying yes takes the agent back with the files you ticked and puts the
// message in its composer, sending nothing. When some files stayed, going
// back, undoing it or finishing it, the dialog names them. One dialog lives
// with each window, since the message it's about leaves the conversation
// while it's open.

import { Dialog } from "@base-ui/react/dialog";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices, useView } from "@/app/services";
import { cn } from "@/lib/utils";
import { PRIMARY, SECONDARY } from "@/settings/controls";
import { BACKDROP, POPUP } from "@/workspaces/new-workspace";
import {
	dismissRewoundNews,
	goBack,
	REWIND_WORDS,
	type RewoundNews,
	useRewindRead,
	useRewoundNews,
} from "@maxhq/shared/agent-view/rewind";
import {
	filesLine,
	FILES_WORDS,
	toldWords,
	useFileTicks,
} from "@maxhq/shared/agent-view/rewind-files";
import {
	REWIND_DIALOG_WORDS,
	rewindGoes,
	rewindNotes,
	rewindRuns,
	rewindStays,
	type StaysPart,
} from "@maxhq/shared/agent-view/rewind-words";
import type { AgentId, RewindPlan, TurnId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { agentKindName } from "@maxhq/shared/status/agent-kind";
import { agentDeviceName } from "@maxhq/shared/view/select";

import { Spinner } from "./icons";
import { RewindFilesPart, RewoundList } from "./rewind-files";

/** A message to take an agent back to: the one that started `turn`. */
type Asked = { readonly agent: AgentId; readonly turn: TurnId };
type AskedState = {
	readonly asked: Asked | null;
	/** Set while the agent goes back, which the dialog waits for. */
	readonly working: boolean;
};

const CLOSED: AskedState = { asked: null, working: false };

const stores = new WeakMap<Services, StoreApi<AskedState>>();

const storeOf = (services: Services): StoreApi<AskedState> => {
	let store = stores.get(services);
	if (!store) {
		store = createStore<AskedState>(() => CLOSED);
		stores.set(services, store);
	}
	return store;
};

/** Opens the dialog for taking an agent back to just before the message that started a turn. */
export const askRewind = (services: Services, agent: AgentId, turn: TurnId): void =>
	storeOf(services).setState({ asked: { agent, turn }, working: false });

const close = (services: Services) => storeOf(services).setState(CLOSED);

const TEXT = "text-[12.5px] leading-[1.5] text-secondary-foreground";

/**
 * What the agent did that stays: a button for each kind with its count,
 * which opens the list of it underneath.
 */
const Stays = ({ parts, runs }: { parts: readonly StaysPart[]; runs: string | null }) => {
	const id = useId();
	const [open, setOpen] = useState<StaysPart["kind"] | null>(null);
	const shown = parts.find((part) => part.kind === open);
	return (
		<section
			aria-labelledby={`${id}-title`}
			className="flex flex-col gap-2 rounded-lg border border-border bg-subpanel px-3 py-2.5"
		>
			<h3 id={`${id}-title`} className="text-[12px] font-[600] text-foreground">
				{REWIND_DIALOG_WORDS.stays}
			</h3>
			{parts.length > 0 ? (
				<div className="flex flex-wrap gap-1">
					{parts.map(({ kind, label }) => (
						<button
							key={kind}
							type="button"
							aria-expanded={kind === open}
							aria-controls={kind === open ? `${id}-list` : undefined}
							onClick={() => setOpen(kind === open ? null : kind)}
							className="inline-flex h-6 items-center gap-1 rounded-[6px] border border-input bg-card px-2 text-[12px] text-foreground tabular-nums outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent"
						>
							{label}
							<ChevronDown
								aria-hidden
								size={11}
								strokeWidth={2.2}
								className={cn(
									"text-muted-foreground transition-transform motion-reduce:transition-none",
									kind === open && "rotate-180"
								)}
							/>
						</button>
					))}
				</div>
			) : null}
			{shown ? (
				<ul
					id={`${id}-list`}
					aria-label={shown.label}
					tabIndex={0}
					className="flex max-h-[168px] flex-col gap-1 overflow-y-auto font-mono text-[11.5px] leading-[1.5] text-secondary-foreground outline-none select-text focus-visible:ring-2 focus-visible:ring-ring"
				>
					{shown.items.map((item, i) => (
						// One step can be in a list twice, as a file edit with two files is.
						<li key={`${item.item} ${i}`} className="break-words">
							{item.text}
						</li>
					))}
					{shown.more ? (
						<li className="font-sans text-muted-foreground">{shown.more}</li>
					) : null}
				</ul>
			) : null}
			{runs ? <p className={TEXT}>{runs}</p> : null}
			<p className="text-[11.5px] text-muted-foreground">{REWIND_DIALOG_WORDS.elsewhere}</p>
		</section>
	);
};

const Title = ({ children }: { children: ReactNode }) => (
	<Dialog.Title className="text-[15px] font-[650] text-foreground-strong">
		{children}
	</Dialog.Title>
);

const Actions = ({ children }: { children: ReactNode }) => (
	<div className="flex items-center justify-end gap-2">{children}</div>
);

const Plan = ({ asked, plan, onDone }: { asked: Asked; plan: RewindPlan; onDone: () => void }) => {
	const { t } = useI18n();
	const services = useServices();
	const store = storeOf(services);
	const working = useStore(store, (s) => s.working);
	const [error, setError] = useState<string | null>(null);
	const name = useView((s) => {
		const agent = s.view.tables.agent.get(asked.agent);
		return agent
			? agentKindName(agent, s.view.tables.account, s.view.tables.model_server)
			: t("This agent");
	});
	const device = useView((s) => agentDeviceName(s.view, asked.agent));
	const lists = plan.files?.kind === "changed" ? plan.files : null;
	const ticks = useFileTicks(lists);
	const line = filesLine(plan.files, device);
	const parts = rewindStays(plan.stays);
	const runs = rewindRuns(plan.stays);

	const go = async () => {
		store.setState({ working: true });
		setError(null);
		const { source, view } = services;
		const went = await goBack(
			source,
			view.getState().view,
			asked.agent,
			asked.turn,
			ticks.pick
		);
		if (went.refused !== undefined) {
			store.setState({ working: false });
			setError(went.refused);
			return;
		}
		quoteInbox.sendRewound(asked.agent, plan);
		onDone();
	};

	return (
		<form
			className="flex flex-col gap-3.5"
			onSubmit={(event) => {
				event.preventDefault();
				if (!working) void go();
			}}
		>
			<div className="flex flex-col gap-1.5">
				<Title>{REWIND_DIALOG_WORDS.title}</Title>
				<Dialog.Description className={TEXT}>{rewindGoes(plan)}</Dialog.Description>
				{line === null ? null : <p className={TEXT}>{line}</p>}
			</div>
			{line === null && lists ? (
				<RewindFilesPart lists={lists} ticks={ticks} off={working} />
			) : null}
			{parts.length > 0 || runs ? <Stays parts={parts} runs={runs} /> : null}
			{rewindNotes(plan, name).map((note) => (
				<p key={note} className={TEXT}>
					{note}
				</p>
			))}
			{error ? (
				<p role="alert" className="text-[12px] text-status-error-text select-text">
					{error}
				</p>
			) : null}
			<Actions>
				<Dialog.Close className={SECONDARY} disabled={working}>
					{t("Cancel")}
				</Dialog.Close>
				<button type="submit" className={PRIMARY} aria-busy={working || undefined}>
					{working ? (
						<Spinner
							size={11}
							className="border-primary-foreground/30 border-t-primary-foreground"
						/>
					) : null}
					{working ? REWIND_DIALOG_WORDS.working : REWIND_WORDS.label}
				</button>
			</Actions>
		</form>
	);
};

/** What came of the files when some stayed, going back, undoing it or finishing it. */
const Told = ({ news }: { news: RewoundNews }) => {
	useI18n();
	const words = toldWords(news.how, news.files);
	return (
		<div className="flex flex-col gap-3.5">
			<div className="flex flex-col gap-1.5">
				<Title>{words.title}</Title>
				<Dialog.Description className={TEXT}>{words.went}</Dialog.Description>
				{words.cut ? <p className={TEXT}>{words.cut}</p> : null}
			</div>
			<RewoundList news={news} />
			<Actions>
				<Dialog.Close className={PRIMARY}>{FILES_WORDS.ok}</Dialog.Close>
			</Actions>
		</div>
	);
};

const Body = ({ asked, onDone }: { asked: Asked; onDone: () => void }) => {
	const { t } = useI18n();
	const { source, view } = useServices();
	const read = useRewindRead(source, view, asked.agent, asked.turn);
	if (read?.plan) return <Plan asked={asked} plan={read.plan} onDone={onDone} />;
	return (
		<div className="flex flex-col gap-3.5">
			<div className="flex flex-col gap-1.5">
				<Title>{read ? REWIND_DIALOG_WORDS.refused : REWIND_DIALOG_WORDS.title}</Title>
				<Dialog.Description
					className={cn(TEXT, "flex items-center gap-2 select-text")}
					role={read ? "alert" : "status"}
				>
					{read ? (
						read.refused
					) : (
						<>
							<Spinner size={11} />
							{REWIND_DIALOG_WORDS.reading}
						</>
					)}
				</Dialog.Description>
			</div>
			<Actions>
				<Dialog.Close className={SECONDARY}>{read ? t("Close") : t("Cancel")}</Dialog.Close>
			</Actions>
		</div>
	);
};

// The text box of an agent's composer, while its pane shows.
const composerOf = (agent: AgentId): HTMLElement | null =>
	document.querySelector<HTMLElement>(
		`[data-agent-pane="${CSS.escape(agent)}"] .composer [contenteditable="true"]`
	);

/** The dialog, shown while a message waits for your answer, or files that stayed wait to be named. */
export const RewindHost = () => {
	useI18n();
	const services = useServices();
	const asked = useStore(storeOf(services), (s) => s.asked);
	const news = useRewoundNews(services.source);
	// The agent that went back, whose composer takes the focus.
	const went = useRef<AgentId | null>(null);
	useEffect(() => () => close(services), [services]);
	return (
		<Dialog.Root
			open={asked !== null || news !== null}
			onOpenChange={(open) => {
				// Once it's on its way, only its answer closes the dialog.
				if (open || storeOf(services).getState().working) return;
				close(services);
				dismissRewoundNews(services.source);
			}}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className={BACKDROP} />
				<Dialog.Popup
					className={cn(
						POPUP,
						"max-h-[76vh] w-[min(480px,calc(100vw-32px))] overflow-y-auto"
					)}
					finalFocus={() => {
						const agent = went.current;
						went.current = null;
						return agent === null ? true : (composerOf(agent) ?? true);
					}}
				>
					{asked ? (
						<Body
							key={`${asked.agent} ${asked.turn}`}
							asked={asked}
							onDone={() => {
								went.current = asked.agent;
								close(services);
							}}
						/>
					) : news ? (
						<Told news={news} />
					) : null}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
};
