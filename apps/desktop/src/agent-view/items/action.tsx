// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Something an agent asked you to do outside the chat, such as plug a phone
// in or type an address: its card, on the question card's frame in the
// action's color. It names what to do, why, the steps and the machine when
// it isn't this Mac, takes a value of the kind the action asks for and
// checks it as you type, says what MaxHQ watches for when it checks by
// itself, and counts down to an optional action's fallback. Done can take
// a note, Can't do this takes a reason, Later puts it off, and Dismiss
// closes a required one without an answer. An optional one has Use the
// fallback now and Wait for me instead. With the card focused, Enter is
// Done, and Esc is what the hint under the buttons says once you went to the
// card or used it. Once it has ended, the card folds to one line.

import { Menu } from "@base-ui/react/menu";
import {
	Ban,
	Bell,
	ChevronDown,
	CircleAlert,
	CircleCheck,
	ClipboardCheck,
	Clock3,
	KeyRound,
	Laptop,
	Lock,
	Network,
	Smartphone,
	Split,
	Undo2,
} from "lucide-react";
import {
	type KeyboardEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useState,
} from "react";

import type {
	ActionAsk,
	ActionChange,
	ActionEnd,
	AttentionAnswer,
	AttentionEvent,
} from "@maxhq/shared/bindings";
import { useServices, useView } from "@/app/services";
import { usePromptPrefs } from "@/app/prompt-prefs";
import { MENU_ITEM, MENU_POPUP } from "@/composer/pickers";
import { CutText } from "@/components/ui/cut-text";
import { cn } from "@/lib/utils";
import { PlainBox } from "@/speech/plain-box";
import {
	ACTION_WORDS,
	BACK,
	cantAnswer,
	checkText,
	checkValue,
	doneAnswer,
	escapeAnswer,
	fallbackAnswer,
	fallbackShare,
	isRequired,
	laterChange,
	laterChoices,
	optionalLine,
	secretHint,
	WAIT_FOR_ME,
	watchingText,
} from "@maxhq/shared/actions/actions";
import {
	ACTION_CARD_WORDS,
	type ActionItem,
	answeredElsewhereText,
	doneAnywayUntil,
	doneWord,
	endedDetail,
	endedTitle,
	putOffText,
	reminderText,
	valueInputMode,
	valueKindText,
} from "@maxhq/shared/actions/card";
import { filledActionSettings } from "@maxhq/shared/actions/settings";
import { lateText, useSend } from "@maxhq/shared/agent-view/answer";
import { keep, keptValue } from "@maxhq/shared/agent-view/kept";
import { rowName, useRow } from "@maxhq/shared/agent-view/context";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { formatClock, formatSpanShort, sentence } from "@maxhq/shared/status/format";
import { deviceName, linkForDevice } from "@maxhq/shared/view/select";

import { Markdown } from "../markdown";
import { CardAnswers, EndedCard, PrimaryButton, SecondaryButton, WaitingCard } from "./card";

const ICON_PROPS = { size: 15, strokeWidth: 1.9, "aria-hidden": true } as const;

/** The card's icon, from what it asks: a phone, a key, an address or a task. */
const iconFor = (ask: ActionAsk): ReactNode => {
	if (ask.check?.check === "usb_device") return <Smartphone {...ICON_PROPS} />;
	if (ask.value?.kind === "secret") return <KeyRound {...ICON_PROPS} />;
	if (ask.value?.kind === "ip" || ask.value?.kind === "url") return <Network {...ICON_PROPS} />;
	return <ClipboardCheck {...ICON_PROPS} />;
};

// A small rounded tag in the card's meta line.
const PILL =
	"inline-flex h-5 max-w-full items-center gap-[5px] rounded-full border px-2 text-[11.5px]";

/** What the card waits on now: the event when the view has it, else the card's own copy. */
const useLive = (item: ActionItem) => {
	const event = useView((s) => s.view.tables.attention.get(item.attention) ?? null);
	const mark = event?.kind === "action" ? (event.action ?? null) : null;
	return {
		event,
		ask: mark?.ask ?? item.ask,
		clock: mark?.clock ?? item.clock,
		checking: mark?.checking ?? item.checking ?? null,
	};
};

/** An event for the shared clocks, from the card when the view has none. */
const eventOf = (item: ActionItem, live: ReturnType<typeof useLive>): AttentionEvent =>
	live.event ?? {
		id: item.attention,
		agent: item.agent,
		kind: "action",
		summary: live.ask.title,
		options: [],
		accepts_text: live.ask.value !== undefined && live.ask.value !== null,
		created_at: item.started_at ?? live.clock.alerted_at,
		expires_at: null,
		action: { ask: live.ask, clock: live.clock, item: item.id, checking: live.checking },
	};

/** A field for a note or a reason, with its own send and back. */
const WordsField = ({
	label,
	placeholder,
	value,
	onChange,
	onSend,
	onBack,
	send,
	needed,
	busy,
}: {
	label: string;
	placeholder: string;
	value: string;
	onChange: (value: string) => void;
	onSend: () => void;
	onBack: () => void;
	send: string;
	/** Set when it can't go empty, as a reason can't. */
	needed: boolean;
	busy: boolean;
}) => {
	useI18n();
	const id = useId();
	const typed = value.trim().length > 0;
	const ready = !needed || typed;
	return (
		<div className="flex flex-col gap-1.5">
			<label htmlFor={id} className="text-[11.5px] font-medium text-prompt-action-text">
				{label}
			</label>
			<PlainBox>
				<textarea
					id={id}
					autoFocus
					rows={2}
					value={value}
					disabled={busy}
					placeholder={placeholder}
					onChange={(event) => onChange(event.target.value)}
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing) return;
						if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							onBack();
						} else if (event.key === "Enter" && !event.shiftKey) {
							event.preventDefault();
							event.stopPropagation();
							// Return right after the one that opened this sends nothing.
							if (typed && !busy) onSend();
						}
					}}
					className="min-h-[52px] resize-y rounded-md border border-input bg-background/40 px-2 py-1.5 text-[12.5px] text-foreground outline-none select-text placeholder:text-subtle-foreground focus:border-ring"
				/>
			</PlainBox>
			<div className="flex items-center gap-2">
				<PrimaryButton onClick={onSend} disabled={!ready || busy} busy={busy} hint={typed}>
					{send}
				</PrimaryButton>
				<SecondaryButton onClick={onBack} disabled={busy} keys="Escape">
					{ACTION_CARD_WORDS.back}
				</SecondaryButton>
			</div>
		</div>
	);
};

/** Later ▾ and the times it offers. */
const LaterMenu = ({
	disabled,
	onPick,
}: {
	disabled: boolean;
	onPick: (until: number) => void;
}) => {
	useI18n();
	const { laterMinutes, morningHour } = usePromptPrefs();
	const now = useNow(60_000);
	return (
		<Menu.Root>
			<Menu.Trigger
				disabled={disabled}
				className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-input bg-secondary px-2.5 text-[12px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
			>
				{ACTION_WORDS.later}
				<ChevronDown aria-hidden className="size-3" strokeWidth={2.2} />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner side="bottom" align="start" sideOffset={6} className="z-[130]">
					<Menu.Popup className={cn(MENU_POPUP, "w-auto min-w-[200px] text-[12.5px]")}>
						{laterChoices(now, laterMinutes, morningHour).map((choice, at) => (
							<Menu.Item
								key={choice.label}
								className={MENU_ITEM}
								label={choice.label}
								// The time counts from the click, not from when the menu drew.
								onClick={() =>
									onPick(
										laterChoices(Date.now(), laterMinutes, morningHour)[at]
											?.until ?? choice.until
									)
								}
							>
								<Clock3
									aria-hidden
									size={13}
									strokeWidth={2}
									className="shrink-0 text-secondary-foreground"
								/>
								<span className="font-[550]">{choice.label}</span>
							</Menu.Item>
						))}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
};

/** The value the action asks for: its field, checked as you type. */
const ValueField = ({
	ask,
	value,
	onChange,
	onEnter,
	busy,
	secretHours,
}: {
	ask: ActionAsk;
	value: string;
	onChange: (value: string) => void;
	onEnter: () => void;
	busy: boolean;
	secretHours: number;
}) => {
	useI18n();
	const id = useId();
	const asked = ask.value;
	if (!asked) return null;
	const secret = asked.kind === "secret";
	const checked = value.trim() ? checkValue(asked.kind, value) : null;
	const good = checked?.ok ? valueKindText(asked.kind) : null;
	return (
		<div className="flex flex-col gap-1">
			<label htmlFor={id} className="text-[11.5px] font-medium text-prompt-action-text">
				{asked.label}
			</label>
			<input
				id={id}
				type={secret ? "password" : "text"}
				inputMode={valueInputMode(asked.kind)}
				autoComplete="off"
				spellCheck={false}
				disabled={busy}
				value={value}
				placeholder={asked.placeholder ?? undefined}
				aria-invalid={checked !== null && !checked.ok}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
					event.preventDefault();
					onEnter();
				}}
				className={cn(
					"h-7 rounded-md border border-input bg-background/40 px-2 text-[12.5px] text-foreground-strong outline-none select-text placeholder:text-subtle-foreground focus:border-ring",
					!secret && asked.kind !== "text" && "font-mono",
					checked !== null && !checked.ok && "border-status-error/60"
				)}
			/>
			{checked !== null && !checked.ok ? (
				<span className="text-[11px] text-status-error-text">{checked.reason}</span>
			) : good ? (
				<span className="flex items-center gap-1 text-[11px] text-status-ready-text">
					<CircleCheck aria-hidden size={11} strokeWidth={2.2} />
					{good}
				</span>
			) : null}
			{secret ? (
				<span className="flex items-start gap-1 text-[11px] text-muted-foreground">
					<Lock aria-hidden size={11} strokeWidth={2.2} className="mt-px shrink-0" />
					{ACTION_CARD_WORDS.secretNote} {secretHint(secretHours)}
				</span>
			) : null}
		</div>
	);
};

/** What the card is doing below its buttons. */
type Mode = "buttons" | "note" | "cant";

const LiveAction = ({ item }: { item: ActionItem }) => {
	useI18n();
	const row = useRow();
	const { answer, agent } = row;
	const name = rowName(row);
	const { source } = useServices();
	const now = useNow(15_000);
	const live = useLive(item);
	const { ask, clock, checking } = live;
	const event = eventOf(item, live);
	const required = isRequired(event);
	const here = useView((s) => linkForDevice(s.view, ask.device)?.route.type === "local");
	// The agent's device keeps the clocks, so its settings say when reminders go.
	const kept = useView((s) => {
		const record = s.view.tables.agent.get(agent);
		const device = record ? s.view.tables.workspace.get(record.workspace)?.device : undefined;
		return device ? (s.view.tables.device_settings.get(device)?.actions ?? null) : null;
	});
	const settings = useMemo(() => filledActionSettings(kept), [kept]);
	const askedBy = useView((s) =>
		ask.asked_by ? (s.view.tables.agent.get(ask.asked_by)?.title ?? null) : null
	);
	const watching = useView((s) =>
		ask.check ? watchingText(checkText(ask.check, (id) => deviceName(s.view, id))) : null
	);

	const [mode, setMode] = useState<Mode>("buttons");
	const [value, setValue] = useState("");
	const [note, setNote] = useState("");
	const [reason, setReason] = useState("");
	const sendAnswer = useCallback(
		(a: AttentionAnswer) => answer(item.attention, a),
		[answer, item.attention]
	);
	const [state, submit] = useSend(sendAnswer);
	const sendChange = useCallback(
		(change: ActionChange) => source.actionLater(item.attention, change),
		[source, item.attention]
	);
	const [changing, change] = useSend(sendChange);
	const busy = state.state === "sending" || changing.state === "sending";

	const asked = ask.value;
	const checked = asked ? checkValue(asked.kind, value) : null;
	const canDone = !busy && (checked === null || checked.ok);

	const done = () => {
		if (!canDone) return;
		const typed = checked?.ok ? checked.value : null;
		submit(doneAnswer(note, typed));
		// A secret leaves the field as it goes, so the screen never shows it again.
		if (asked?.kind === "secret") setValue("");
	};
	const cant = () => {
		if (busy || !reason.trim()) return;
		submit(cantAnswer(reason));
	};
	const escape = () => {
		if (busy) return;
		submit(escapeAnswer(event));
	};

	const onKeyDown = (key: KeyboardEvent<HTMLElement>) => {
		if (key.metaKey || key.ctrlKey || key.altKey || key.nativeEvent.isComposing) return;
		if (key.key === "Escape") {
			if (key.defaultPrevented || mode !== "buttons") return;
			key.preventDefault();
			key.stopPropagation();
			escape();
			return;
		}
		// Enter on the card itself is Done, as its button's hint says.
		if (key.key === "Enter" && key.target === key.currentTarget && mode === "buttons") {
			key.preventDefault();
			done();
		}
	};

	const until = clock.later_until ?? null;
	const putOff = until !== null && until > now;
	const share = fallbackShare(event, now);
	const reminded = reminderText(event.created_at, clock.reminded_at, settings.reminders, now);
	// Your answer lost to another device's. The card folds once its end
	// arrives, and says there that another device answered first.
	const lost = state.state === "late";
	useEffect(() => {
		if (lost) keep(lostKey(item.attention), true);
	}, [lost, item.attention]);

	return (
		<WaitingCard
			label={ACTION_WORDS.card}
			lead={ACTION_WORDS.card}
			icon={iconFor(ask)}
			title={<span data-find="plain">{ask.title}</span>}
			name={name}
			since={item.started_at}
			accent="action"
			onKeyDown={onKeyDown}
			status={
				required
					? undefined
					: translate("{{agent}} asked {{time}} ago", {
							agent: name,
							time: formatSpanShort(Math.max(0, now - event.created_at)),
						})
			}
		>
			{required || !here || askedBy ? (
				<div className="flex flex-wrap items-center gap-1.5">
					{required ? (
						<span
							className={cn(
								PILL,
								"border-prompt-action/40 bg-prompt-action/12 font-semibold text-prompt-action-text"
							)}
						>
							{ACTION_WORDS.required}
						</span>
					) : null}
					{here ? null : (
						<span
							className={cn(
								PILL,
								"border-border bg-background/60 text-secondary-foreground"
							)}
						>
							<Laptop aria-hidden size={11} strokeWidth={2} />
							<CutText
								text={translate("On {{device}}", { device: ask.device_name })}
							/>
						</span>
					)}
					{askedBy ? (
						<span
							className={cn(
								PILL,
								"border-border bg-background/60 text-secondary-foreground"
							)}
						>
							<CutText text={translate("Asked by {{agent}}", { agent: askedBy })} />
						</span>
					) : null}
				</div>
			) : null}
			{required ? null : (
				<div className="flex flex-col gap-1.5 text-[12px] text-foreground">
					<span>{optionalLine(event, now, name)}</span>
					{share !== null ? (
						<div
							role="progressbar"
							aria-label={translate("Time before the fallback")}
							aria-valuemin={0}
							aria-valuemax={100}
							aria-valuenow={Math.round(share * 100)}
							className="h-[3px] overflow-hidden rounded-sm bg-track"
						>
							<i
								className="block h-full bg-prompt-action"
								style={{ width: `${share * 100}%` }}
							/>
						</div>
					) : null}
				</div>
			)}
			{ask.steps ? <Markdown text={ask.steps} className="gap-1.5 text-[12.5px]" /> : null}
			<p className="text-[12px] text-muted-foreground select-text">
				{ACTION_CARD_WORDS.why} <span data-find="plain">{ask.why}</span>
			</p>
			{ask.check ? (
				checking?.state === "unavailable" ? (
					<p className="flex items-center gap-2 rounded-[7px] border border-dashed border-border px-2.5 py-1.5 text-[12px] text-muted-foreground">
						<CircleAlert aria-hidden size={13} strokeWidth={2} className="shrink-0" />
						{sentence(checking.why)}. {translate("Press Done when it's done.")}
					</p>
				) : (
					<p className="flex items-center gap-2 rounded-[7px] border border-dashed border-prompt-action/45 px-2.5 py-1.5 text-[12px] text-prompt-action-text">
						<span
							aria-hidden
							className="size-3 shrink-0 animate-starting rounded-full border-[1.5px] border-prompt-action/30 border-t-prompt-action"
						/>
						{watching}
					</p>
				)
			) : null}
			<ValueField
				ask={ask}
				value={value}
				onChange={setValue}
				onEnter={done}
				busy={busy}
				secretHours={settings.secret_hours}
			/>
			{reminded ? (
				<p className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
					<Bell aria-hidden size={12} strokeWidth={2} className="shrink-0" />
					{reminded}
				</p>
			) : null}
			{putOff ? (
				<p className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
					<Clock3 aria-hidden size={12} strokeWidth={2} className="shrink-0" />
					{putOffText(until, now)}
					<button
						type="button"
						disabled={busy}
						onClick={() => change(BACK)}
						className="hit cursor-pointer rounded-[4px] font-medium text-prompt-action-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
					>
						{ACTION_CARD_WORDS.bringBack}
					</button>
				</p>
			) : null}
			{mode === "note" ? (
				<WordsField
					label={ACTION_CARD_WORDS.note}
					placeholder={ACTION_CARD_WORDS.notePlaceholder}
					value={note}
					onChange={setNote}
					onSend={done}
					onBack={() => setMode("buttons")}
					send={doneWord(ask)}
					needed={false}
					busy={busy}
				/>
			) : mode === "cant" ? (
				<WordsField
					label={ACTION_CARD_WORDS.reason}
					placeholder={ACTION_CARD_WORDS.reasonPlaceholder}
					value={reason}
					onChange={setReason}
					onSend={cant}
					onBack={() => setMode("buttons")}
					send={ACTION_CARD_WORDS.sendReason}
					needed
					busy={busy}
				/>
			) : (
				<CardAnswers>
					<PrimaryButton
						onClick={done}
						disabled={!canDone}
						busy={state.state === "sending"}
					>
						{doneWord(ask)}
					</PrimaryButton>
					{required ? (
						<SecondaryButton onClick={() => setMode("cant")} disabled={busy}>
							{ACTION_WORDS.cant}
						</SecondaryButton>
					) : (
						<>
							<SecondaryButton
								onClick={() => submit(fallbackAnswer())}
								disabled={busy}
								keys="Escape"
							>
								<Split aria-hidden size={12} strokeWidth={2} className="mr-1.5" />
								{ACTION_WORDS.fallbackNow}
							</SecondaryButton>
							<SecondaryButton onClick={() => change(WAIT_FOR_ME)} disabled={busy}>
								{ACTION_WORDS.waitForMe}
							</SecondaryButton>
						</>
					)}
					<LaterMenu disabled={busy} onPick={(at) => change(laterChange(at))} />
					{required ? (
						<SecondaryButton onClick={escape} disabled={busy} keys="Escape">
							{ACTION_CARD_WORDS.dismiss}
						</SecondaryButton>
					) : null}
					<button
						type="button"
						onClick={() => setMode("note")}
						disabled={busy}
						className="h-7 cursor-pointer rounded-md px-1.5 text-[12px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
					>
						{ACTION_CARD_WORDS.addNote}
					</button>
					<span className="ml-auto text-[11.5px] text-muted-foreground">
						{required ? ACTION_CARD_WORDS.escDismisses : ACTION_CARD_WORDS.escFallback}
					</span>
				</CardAnswers>
			)}
			{state.state === "failed" || changing.state === "failed" ? (
				<p role="alert" className="text-[11.5px] text-status-error-text">
					{state.state === "failed"
						? state.message
						: changing.state === "failed"
							? changing.message
							: null}
				</p>
			) : state.state === "late" ? (
				<p role="status" className="text-[11.5px] text-muted-foreground">
					{lateText(state, now)}
				</p>
			) : null}
		</WaitingCard>
	);
};

const ENDED_ICON: Record<ActionEnd["state"], ReactNode> = {
	done: <CircleCheck {...ICON_PROPS} size={14} className="text-prompt-action" />,
	cant: <Ban {...ICON_PROPS} size={14} className="text-subtle-foreground" />,
	fell_back: <Split {...ICON_PROPS} size={14} className="text-subtle-foreground" />,
	expired: <Clock3 {...ICON_PROPS} size={14} className="text-subtle-foreground" />,
	withdrawn: <Undo2 {...ICON_PROPS} size={14} className="text-subtle-foreground" />,
	dismissed: <Ban {...ICON_PROPS} size={14} className="text-subtle-foreground" />,
};

/** Where a card notes that your answer came after another device's. */
const lostKey = (attention: string): string => `action-lost:${attention}`;

/**
 * An action that has ended, folded to one line, with Done anyway for a
 * while after a fallback. When your answer lost to another device's, a
 * line under it says so.
 */
const EndedAction = ({ item, end }: { item: ActionItem; end: ActionEnd }) => {
	useI18n();
	const { answer } = useRow();
	const now = useNow(60_000);
	const lost = keptValue(lostKey(item.attention), false);
	const sendAnswer = useCallback(
		(a: AttentionAnswer) => answer(item.attention, a),
		[answer, item.attention]
	);
	const [state, submit] = useSend(sendAnswer);
	const line = endedTitle(end.state, item.ask.title);
	const detail = endedDetail(end);
	const until = doneAnywayUntil(end);
	const anyway = until !== null && until > now && state.state !== "sent";
	return (
		<EndedCard
			label={line}
			icon={ENDED_ICON[end.state]}
			title={
				<span title={detail ? `${line} · ${detail}` : line} className="select-text">
					<span
						data-find="plain"
						className={end.state === "done" ? "text-foreground" : undefined}
					>
						{line}
					</span>
					{detail ? (
						<span className="text-subtle-foreground">
							{" · "}
							{end.secret ? (
								<Lock
									aria-hidden
									size={11}
									strokeWidth={2.2}
									className="mr-1 inline align-[-1px]"
								/>
							) : null}
							{detail}
						</span>
					) : null}
				</span>
			}
			meta={
				anyway ? (
					<span className="flex items-center gap-2">
						<button
							type="button"
							disabled={state.state === "sending"}
							onClick={() => submit(doneAnswer())}
							className="hit cursor-pointer rounded-[4px] font-medium text-prompt-action-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
						>
							{ACTION_CARD_WORDS.doneAnyway}
						</button>
						{formatClock(end.at)}
					</span>
				) : (
					formatClock(end.at)
				)
			}
		>
			{lost ? (
				<p role="status" className="ml-[22px] text-[11.5px] text-muted-foreground">
					{answeredElsewhereText(end, now)}
				</p>
			) : null}
			{state.state === "failed" ? (
				<p role="alert" className="ml-[22px] text-[11.5px] text-status-error-text">
					{state.message}
				</p>
			) : null}
		</EndedCard>
	);
};

/** An action an agent asked you to do, waiting or ended. */
export const ActionCard = ({ item }: { item: ActionItem }) =>
	item.end ? <EndedAction item={item} end={item.end} /> : <LiveAction item={item} />;
