// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The quieter items: errors, compaction, a stopped turn, a fresh session,
// notices from the CLI, a move to another vendor, where a fork starts,
// where you took the agent back, and anything MaxHQ doesn't know how to
// show yet.

import {
	ArrowRight,
	ArrowRightLeft,
	CircleAlert,
	CircleStop,
	History,
	Info,
	ListOrdered,
	RotateCcw,
	Shrink,
	Split,
	TriangleAlert,
} from "lucide-react";
import type { ReactNode } from "react";

import { openLeft } from "@/app/fork-agent";
import { openAgent } from "@/app/open-agent";
import { useServices, useSteadyView, useView } from "@/app/services";
import { cn } from "@/lib/utils";
import { openCliSignIn } from "@/settings/cli-sign-in";
import { openSettings } from "@/settings/store";
import type { AccountId } from "@maxhq/shared/bindings";
import {
	forkLine,
	forkNote,
	handoffKinds,
	handoffTitle,
	isOpen,
	newSessionLine,
} from "@maxhq/shared/agent-view/format";
import { useRow } from "@maxhq/shared/agent-view/context";
import { routedLine } from "@maxhq/shared/agent-view/route";
import {
	finishRewind,
	REWIND_WORDS,
	undoRewind,
	useRewindLine,
} from "@maxhq/shared/agent-view/rewind";
import { canFinish, FILES_WORDS } from "@maxhq/shared/agent-view/rewind-files";
import { rewindNote, rewindTitle } from "@maxhq/shared/agent-view/rewind-words";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { signInAction } from "@maxhq/shared/settings/cli-sign-in";
import type { AgentKind } from "@maxhq/shared/status/agent-kind";
import { formatTokens } from "@maxhq/shared/status/format";
import { handoffEndText } from "@maxhq/shared/local-models/handoff";

import { Spinner } from "../icons";
import { SecondaryButton } from "./card";
import type { ItemOf } from "./types";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

/**
 * Sign in again, for an error a login that's signed out caused: the in-app
 * login, or the Settings page that sends that kind of login.
 */
const SignInAgain = ({ account }: { account: AccountId }) => {
	useI18n();
	const services = useServices();
	const view = useSteadyView();
	const action = signInAction(view, account);
	if (!action) return null;
	return (
		<div>
			<SecondaryButton
				onClick={() =>
					action.kind === "login"
						? openCliSignIn(services, action.account.id)
						: openSettings(services, {
								kind: "login",
								login: action.section,
								device: action.device,
							})
				}
			>
				{translate("Sign in again")}
			</SecondaryButton>
		</div>
	);
};

/** Something that went wrong. */
export const ErrorRow = ({ item }: { item: ItemOf<"error"> }) => {
	useI18n();
	return (
		<div className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/6 px-3 py-2 text-[12.5px]">
			<CircleAlert
				size={14}
				strokeWidth={1.9}
				aria-hidden
				className="mt-[3px] shrink-0 text-destructive"
			/>
			<div className="flex min-w-0 flex-1 flex-col gap-2">
				<p
					data-find="plain"
					className="leading-normal break-words text-foreground select-text"
				>
					{item.message}
				</p>
				{item.sign_in ? <SignInAgain account={item.sign_in} /> : null}
			</div>
			{item.retrying ? (
				<span className="inline-flex shrink-0 items-center gap-1.5 pt-0.5 text-[11.5px] text-status-error-text">
					<Spinner size={10} className="border-destructive/25 border-t-destructive" />
					{translate("Retrying")}
				</span>
			) : null}
		</div>
	);
};

/** A line across the column with a few words in the middle. */
export const Divider = ({
	icon,
	after,
	children,
}: {
	icon: ReactNode;
	/** What follows the words and stays whole where they're cut short, such as a button. */
	after?: ReactNode;
	children?: ReactNode;
}) => {
	useI18n();
	return (
		<div className="flex items-center gap-3 py-0.5 text-[11.5px] text-muted-foreground">
			<span className="h-px min-w-3 flex-1 bg-border" />
			<span className="inline-flex min-w-0 items-center gap-1.5 tabular-nums">
				{icon}
				{children ? <span className="min-w-0 truncate">{children}</span> : null}
				{after}
			</span>
			<span className="h-px min-w-3 flex-1 bg-border" />
		</div>
	);
};

/** The CLI shrinking the conversation to fit. */
export const CompactionRow = ({ item }: { item: ItemOf<"compaction"> }) => {
	useI18n();
	return (
		<Divider
			icon={
				isOpen(item.status) ? (
					<Spinner size={10} />
				) : (
					<Shrink size={12} strokeWidth={1.9} aria-hidden />
				)
			}
		>
			{isOpen(item.status)
				? translate("Compacting the conversation")
				: item.before_tokens !== null && item.after_tokens !== null
					? translate("Compacted the conversation, {{tokens}} to {{tokens2}} tokens", {
							tokens: formatTokens(item.before_tokens),
							tokens2: formatTokens(item.after_tokens),
						})
					: translate("Compacted the conversation")}
		</Divider>
	);
};

/** A turn you stopped. */
export const InterruptedRow = () => {
	useI18n();
	return (
		<Divider icon={<CircleStop size={12} strokeWidth={1.9} aria-hidden />}>
			{translate("You stopped this turn")}
		</Divider>
	);
};

/** Where a task's run started the agent on a fresh session. */
export const NewSessionRow = () => {
	useI18n();
	return (
		<Divider icon={<RotateCcw size={12} strokeWidth={1.9} aria-hidden />}>
			{newSessionLine()}
		</Divider>
	);
};

/** A message from the CLI or maxd. */
export const NoticeRow = ({ item }: { item: ItemOf<"notice"> }) => {
	useI18n();
	const warning = item.level === "warning";
	return (
		<div
			className={cn(
				"flex items-start gap-2 px-1.5 text-[12.5px] leading-normal",
				warning ? "text-status-busy-text" : "text-muted-foreground"
			)}
		>
			{warning ? (
				<TriangleAlert
					size={14}
					strokeWidth={1.9}
					aria-hidden
					className="mt-[3px] shrink-0 text-status-busy"
				/>
			) : (
				<Info size={14} strokeWidth={1.9} aria-hidden className="mt-[3px] shrink-0" />
			)}
			<p data-find="plain" className="min-w-0 break-words select-text">
				{item.message}
			</p>
		</div>
	);
};

/** One end of a move, with the model by its label. */
const HandoffEnd = ({ kind, model }: { kind: AgentKind; model: string | null }) => {
	useI18n();
	const text = useView((s) => handoffEndText(s.view, kind, model));
	return <span className="font-medium text-secondary-foreground">{text}</span>;
};

/**
 * Where the agent moved to another vendor, marking the context handoff. It
 * waits until the next message carries the conversation over. The move says
 * which end ran on a local model.
 */
export const HandoffRow = ({ item }: { item: ItemOf<"handoff"> }) => {
	useI18n();
	const kinds = handoffKinds(item);
	return (
		<Divider icon={<ArrowRightLeft size={12} strokeWidth={1.9} aria-hidden />}>
			{handoffTitle(item.status)}{" "}
			<span className="inline-flex items-center gap-1">
				<HandoffEnd kind={kinds.from} model={item.from_model} />
				<ArrowRight size={11} strokeWidth={1.9} aria-label={translate("to")} />
				<HandoffEnd kind={kinds.to} model={item.to_model} />
			</span>
		</Divider>
	);
};

/** Where the agent moved along its priority list, and why. */
export const RoutedRow = ({ item }: { item: ItemOf<"routed"> }) => {
	useI18n();
	const line = useView((s) => routedLine(item, s.view));
	return (
		<div className="flex items-start justify-center gap-[7px] text-[12px] leading-[1.55] text-muted-foreground">
			<ListOrdered size={13} strokeWidth={1.9} aria-hidden className="mt-[3px] shrink-0" />
			<p data-find="plain" className="min-w-0 max-w-[560px] break-words select-text">
				{line}
			</p>
		</div>
	);
};

// The words under a line across the column.
const LINE_NOTE =
	"mx-auto max-w-[560px] text-center text-[11.5px] leading-normal text-balance text-muted-foreground";

/**
 * Where a fork starts: what comes before it is a copy of another agent's
 * conversation, which it opens while that agent is still there.
 */
export const ForkRow = ({ item }: { item: ItemOf<"fork"> }) => {
	useI18n();
	const services = useServices();
	const title = useView((s) => s.view.tables.agent.get(item.from)?.title ?? null);
	const line = forkLine(title ?? item.title);
	return (
		<div className="flex flex-col gap-1">
			<Divider icon={<Split size={12} strokeWidth={1.9} aria-hidden />}>
				{title === null ? (
					line
				) : (
					<button
						type="button"
						onClick={() => openAgent(services, item.from)}
						className="cursor-pointer underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline"
					>
						{line}
					</button>
				)}
			</Divider>
			<p className={LINE_NOTE}>{forkNote(title === null)}</p>
		</div>
	);
};

// A button in the words under a line.
const LINE_BUTTON =
	"inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] px-1 font-medium text-foreground underline-offset-2 outline-none select-none hover:underline focus-visible:ring-2 focus-visible:ring-ring aria-busy:cursor-default aria-busy:no-underline";

/**
 * Where you took the agent back to one of your messages, how much it left,
 * and how its files stand. Until your next message it has Undo, and Finish
 * too when maxd stopped before the files were all back. After that it opens
 * what was there as a new agent, when the CLI can copy that. Nothing is
 * offered while the files are being written.
 */
export const RewindRow = ({ item }: { item: ItemOf<"rewind"> }) => {
	useI18n();
	const services = useServices();
	const { agent, readOnly } = useRow();
	const { source, view } = services;
	const last = useRewindLine(source, agent, item.id);
	const working = last?.state === "working";
	const writing = item.files?.state === "writing";
	const undo = async () => {
		if (await undoRewind(source, view.getState().view, agent, item.id))
			quoteInbox.sendRewound(agent, null);
	};
	const finish = () => void finishRewind(source, view.getState().view, agent, item.id);
	const open = () => openLeft(services, agent, item.id);
	const acts = !readOnly && !writing && (item.undo || item.open);
	const finishes = acts && canFinish(item.files, item.undo);
	return (
		<div className="flex flex-col gap-1">
			<Divider icon={<History size={12} strokeWidth={1.9} aria-hidden />}>
				{rewindTitle(item)}
			</Divider>
			<p className={LINE_NOTE}>
				{writing ? (
					<Spinner size={10} className="mr-1.5 inline-block align-[-1px]" />
				) : null}
				{rewindNote(item)}
				{finishes ? (
					<>
						{" "}
						<button
							type="button"
							aria-busy={working || undefined}
							onClick={finish}
							className={LINE_BUTTON}
						>
							{FILES_WORDS.finish}
						</button>
					</>
				) : null}
				{acts ? (
					<>
						{" "}
						<button
							type="button"
							aria-busy={working || undefined}
							onClick={() => void (item.undo ? undo() : open())}
							className={LINE_BUTTON}
						>
							{working ? <Spinner size={10} /> : null}
							{item.undo ? REWIND_WORDS.undo : REWIND_WORDS.open}
						</button>
					</>
				) : null}
			</p>
			{last?.state === "failed" ? (
				<p role="alert" className={cn(LINE_NOTE, "text-status-error-text select-text")}>
					{last.reason}
				</p>
			) : null}
		</div>
	);
};

/** Something the driver can't show yet. */
export const UnknownRow = ({ item }: { item: ItemOf<"unknown"> }) => {
	useI18n();
	return (
		<div className="flex items-center gap-2 px-1.5 text-[12.5px] text-muted-foreground">
			<Info size={14} strokeWidth={1.9} aria-hidden className="shrink-0" />
			<span>{translate("MaxHQ can't show this item yet")}</span>
			<span className="truncate font-mono text-[11px] text-subtle-foreground select-text">
				{item.native_kind}
			</span>
		</div>
	);
};
