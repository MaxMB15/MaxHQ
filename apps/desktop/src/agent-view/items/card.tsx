// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Pieces the approval, question and action cards share: the frame of a
// card that waits on you, in the color Settings picked for its kind, its
// header, and the quiet card it becomes once it's answered.

import { type FocusEvent, type KeyboardEvent, type ReactNode, useCallback, useRef } from "react";

import type { Timestamp } from "@maxhq/shared/bindings";
import { isInside, typesInto, useMeantKeys } from "@/lib/meant-keys";
import { cn } from "@/lib/utils";
import { tourMark } from "@/tour/mark";
import { formatDuration, showHidden } from "@maxhq/shared/status/format";

import { useWaitingCard } from "../conversation-cards";
import { Elapsed } from "../elapsed";
import { Spinner } from "../icons";
import { composerBeside, useCardHandOff } from "../pane-focus";
import { lateText, type SendState } from "@maxhq/shared/agent-view/answer";
import type { OptionKey } from "./option-keys";
import { useNow } from "@maxhq/shared/lib/clock";
import { dismissSentBy } from "@maxhq/shared/agent-view/dismiss";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

/** Text with `backticks` drawn as code, and what it would hide spelled out. */
export const CodeTitle = ({
	text,
	find = false,
}: {
	text: string;
	/** Set when find counts its text. */
	find?: boolean;
}) => {
	useI18n();
	return (
		<span data-find={find ? "plain" : undefined}>
			{showHidden(text)
				.split("`")
				.map((part, i) =>
					i % 2 === 1 ? (
						// Parts of one fixed string, so their place is their identity.
						<code
							key={i}
							className="rounded-[4px] border border-prompt-question/30 bg-background/60 px-[5px] py-px font-mono text-[12px] font-medium text-foreground"
						>
							{part}
						</code>
					) : (
						part
					)
				)}
		</span>
	);
};

// Whole minutes once it has waited a minute, so the label doesn't tick.
const waited = (ms: number): string =>
	formatDuration(ms < 60_000 ? ms : Math.floor(ms / 60_000) * 60_000);

/** What a waiting card asks for: an answer, or something you do. */
export type Accent = "question" | "action";

/**
 * Each kind's frame, mark and words, in the colors Settings picked. Its
 * surface lets nothing through, as its answers can lie over the rest of it.
 */
export const ACCENT: Record<Accent, { frame: string; mark: string; text: string }> = {
	question: {
		frame: "border-prompt-question/45 bg-(--card-surface) [--card-surface:color-mix(in_srgb,var(--prompt-question)_7%,var(--background))] focus:border-prompt-question focus:ring-prompt-question/25",
		mark: "text-prompt-question",
		text: "text-prompt-question-text",
	},
	action: {
		frame: "border-prompt-action/45 bg-(--card-surface) [--card-surface:color-mix(in_srgb,var(--prompt-action)_7%,var(--background))] focus:border-prompt-action focus:ring-prompt-action/25",
		mark: "text-prompt-action",
		text: "text-prompt-action-text",
	},
};

const plain = ({ metaKey, ctrlKey, altKey }: KeyboardEvent) => !metaKey && !ctrlKey && !altKey;

// The keys that can answer a card, or press a button in it.
const answers = (event: KeyboardEvent): boolean => {
	const { key, shiftKey, target } = event;
	if (!plain(event)) return false;
	if (key === "Enter") return !(shiftKey && typesInto(target));
	if (key === " ") return target !== event.currentTarget && !typesInto(target);
	return key === "Escape" || (/^[1-9]$/.test(key) && !typesInto(target));
};

// Whether a field holds something you typed.
const holdsText = (at: EventTarget): boolean =>
	typesInto(at) &&
	(at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement
		? at.value
		: (at.textContent ?? "")
	).trim() !== "";

/**
 * The frame of a card that waits on you. Going to the request focuses it,
 * so the keys it handles work without a click. While it shows, the cards
 * that float over the conversation fold. A stray key never answers it: see
 * `useMeantKeys`. Nor does Esc, which gets you out of so much else that it's
 * often pressed once too many, until you went to the card yourself or used
 * it, and never over what you typed. Text typed on the card goes to the
 * composer, so the Return after it isn't the card's. Once it's answered, the
 * next card or the composer has your keys.
 */
export const WaitingCard = ({
	label,
	icon,
	title,
	name,
	since,
	children,
	onKeyDown,
	onLeave,
	accent = "question",
	lead,
	status,
	still = false,
}: {
	label: string;
	icon: ReactNode;
	title: ReactNode;
	/** What the agent goes by, as `rowName` says. */
	name: string;
	since: Timestamp | null;
	children: ReactNode;
	onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
	/** The focus went somewhere else in the window. */
	onLeave?: () => void;
	/** Whether it asks for an answer, the default, or for something you do. */
	accent?: Accent;
	/** A small line above the title that says what kind of card it is. */
	lead?: string;
	/** What the header says on the right, in place of how long the agent waited. */
	status?: ReactNode;
	/** Set for a card that only shows, as a preview does: nothing in it selects or takes the focus. */
	still?: boolean;
}) => {
	useI18n();
	const look = ACCENT[accent];
	const waiting = useWaitingCard();
	const part = useRef<HTMLElement>(null);
	const hold = useCallback(
		(element: HTMLElement | null) => {
			part.current = element;
			return waiting?.(element);
		},
		[waiting]
	);
	useCardHandOff(part);
	const { yours, guard } = useMeantKeys<HTMLElement>(answers);
	const onKey = (event: KeyboardEvent<HTMLElement>) => {
		if (!isInside(event)) return;
		if (event.key === "Escape" && (!yours() || holdsText(event.target))) return;
		onKeyDown?.(event);
		if (event.defaultPrevented || event.target !== event.currentTarget) return;
		if (plain(event) && /^[^\d\s]$/u.test(event.key))
			composerBeside(event.currentTarget)?.focus();
	};
	const onBlur = (event: FocusEvent<HTMLElement>) => {
		if (!isInside(event) || event.currentTarget.contains(event.relatedTarget)) return;
		// Another app coming up isn't you going elsewhere.
		if (document.hasFocus()) onLeave?.();
	};
	return (
		<section
			ref={still ? undefined : hold}
			aria-label={label}
			tabIndex={still ? undefined : -1}
			data-waiting-card={still ? undefined : ""}
			{...(still ? null : tourMark("answer"))}
			data-accent={accent}
			{...guard}
			onKeyDown={onKey}
			onBlur={onBlur}
			className={cn(
				"group/card flex flex-col gap-2.5 rounded-lg border p-3 outline-none focus:ring-2 low:gap-2 low:p-2.5",
				look.frame
			)}
		>
			{/* How long it waits goes under the title before it squeezes it. */}
			<header className="flex flex-wrap items-start gap-x-[9px]">
				<span className={cn("grid h-5 shrink-0 place-items-center", look.mark)}>
					{icon}
				</span>
				<h3
					className={cn(
						"min-w-0 flex-[1_1_min(14rem,calc(100%-24px))] text-[13px] leading-5 font-semibold wrap-anywhere text-foreground-strong",
						!still && "select-text"
					)}
				>
					{lead ? (
						<>
							<span
								className={cn(
									"block text-[11px] leading-[14px] font-medium",
									look.text
								)}
							>
								{lead}
							</span>
							<span>{title}</span>
						</>
					) : (
						title
					)}
				</h3>
				<span
					className={cn(
						"ml-6 max-w-[calc(100%-24px)] truncate pt-px text-[11.5px] leading-5 tabular-nums",
						look.text
					)}
				>
					{status ?? (
						<>
							{name} {translate(" is waiting")}
							{since !== null ? (
								<>
									, <Elapsed since={since} format={waited} />
								</>
							) : null}
						</>
					)}
				</span>
			</header>
			<div className="flex flex-col gap-2.5 low:gap-2">{children}</div>
		</section>
	);
};

/**
 * A waiting card's answers. They stick to the end of what shows of the card,
 * so they're in sight also while the card is taller than its pane. They stay
 * under its title, so you never see an answer without what it answers.
 */
export const CardAnswers = ({ children }: { children: ReactNode }) => (
	<div className="sticky bottom-(--covered-end,0px) z-[1] -mx-2 -my-1.5 flex flex-wrap items-center gap-1.5 bg-(--card-surface) px-2 py-1.5">
		{children}
	</div>
);

/** The room a button keeps at its start for its `Digit`. */
export const DIGIT_ROOM = "relative pl-4";

/**
 * The digit that picks an answer, while the card has the focus. It shows in
 * room its button keeps for it, so pressing an answer, which gives the card
 * the focus, never moves the answers.
 */
export const Digit = ({ of }: { of: OptionKey | undefined }) =>
	of?.digit ? (
		<kbd
			aria-hidden
			className="invisible absolute left-1.5 font-sans text-[10.5px] font-medium tabular-nums opacity-70 group-focus-within/card:visible"
		>
			{of.digit}
		</kbd>
	) : null;

/** The mark on the button Enter presses. */
export const EnterMark = () => (
	<span aria-hidden data-enter-mark="" className="text-[10.5px] font-medium opacity-70">
		⏎
	</span>
);

/**
 * A main button, with the Enter hint. WebKit's Tab skips a button without a
 * tabindex of its own, so every button of a card has one.
 */
export const PrimaryButton = ({
	children,
	onClick,
	disabled,
	busy,
	option,
	hint = option?.picked ?? true,
	submit = false,
	title,
}: {
	children: ReactNode;
	onClick?: () => void;
	disabled?: boolean;
	busy?: boolean;
	/** The key that picks it, on a card whose answers have keys. */
	option?: OptionKey;
	hint?: boolean;
	/** Set to send the form it's in. */
	submit?: boolean;
	/** What it does, on hover. */
	title?: string;
}) => {
	useI18n();
	return (
		<button
			type={submit ? "submit" : "button"}
			onClick={onClick}
			disabled={disabled}
			title={title}
			tabIndex={0}
			aria-keyshortcuts={option?.digit ? String(option.digit) : undefined}
			className={cn(
				"inline-flex min-h-7 max-w-full cursor-pointer items-center gap-2 rounded-md bg-primary px-2.5 py-1 text-left text-[12px] font-semibold wrap-anywhere text-primary-foreground shadow-lit hover:bg-primary/90 disabled:cursor-default disabled:opacity-60",
				option?.digit && DIGIT_ROOM
			)}
		>
			{busy ? (
				<Spinner
					size={11}
					className="border-primary-foreground/30 border-t-primary-foreground"
				/>
			) : null}
			<Digit of={option} />
			{children}
			{hint ? <EnterMark /> : null}
		</button>
	);
};

/** A plain button beside the main one. */
export const SecondaryButton = ({
	children,
	onClick,
	disabled,
	keys,
	option,
	className,
	title,
}: {
	children: ReactNode;
	onClick: () => void;
	disabled?: boolean;
	/** The key that does the same, in the form `aria-keyshortcuts` takes. */
	keys?: string;
	/** The key that picks it, on a card whose answers have keys. */
	option?: OptionKey;
	className?: string;
	/** What it does, on hover. */
	title?: string;
}) => {
	useI18n();
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={disabled}
			title={title}
			tabIndex={0}
			aria-keyshortcuts={keys ?? (option?.digit ? String(option.digit) : undefined)}
			className={cn(
				"inline-flex min-h-7 max-w-full cursor-pointer items-center rounded-md border border-input bg-secondary px-2.5 py-1 text-left text-[12px] wrap-anywhere text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-60",
				option && "gap-2",
				option?.digit && DIGIT_ROOM,
				option?.picked && "border-selected-ring bg-selected",
				className
			)}
		>
			<Digit of={option} />
			{children}
			{option?.picked ? <EnterMark /> : null}
		</button>
	);
};

/**
 * How the last answer went, under a card's buttons. `dismissed` when the
 * last one sent was Dismiss, which stops the turn rather than answer.
 */
export const SendNote = ({
	state,
	name,
	dismissed = false,
}: {
	state: SendState;
	/** What the agent goes by, as `rowName` says. */
	name: string;
	dismissed?: boolean;
}) => {
	useI18n();
	const now = useNow(60_000);
	if (state.state === "failed") {
		return (
			<p role="alert" className="text-[11.5px] text-status-error-text">
				{state.message}
			</p>
		);
	}
	if (state.state === "late") {
		// Where and when the answer that got there first came from.
		return (
			<p role="status" className="text-[11.5px] text-muted-foreground">
				{lateText(state, now)}
			</p>
		);
	}
	if (state.state === "sent" && dismissed) {
		return (
			<p role="status" className="text-[11.5px] text-muted-foreground">
				{dismissSentBy(name)}
			</p>
		);
	}
	if (state.state === "sent") {
		return (
			<p role="status" className="text-[11.5px] text-prompt-question-text">
				{translate("Answer sent. Waiting for ")}
				{name} {translate(" to pick it up.")}
			</p>
		);
	}
	return null;
};

/** The quiet card an approval or question becomes once it has ended. */
export const EndedCard = ({
	label,
	icon,
	title,
	meta,
	children,
}: {
	label: string;
	icon: ReactNode;
	title: ReactNode;
	meta?: ReactNode;
	children?: ReactNode;
}) => {
	useI18n();
	return (
		<section
			aria-label={label}
			className="flex flex-col gap-1.5 rounded-lg border border-border bg-subpanel px-3 py-2"
		>
			<div className="flex min-w-0 items-center gap-2 text-[12.5px]">
				<span className="grid shrink-0 place-items-center">{icon}</span>
				<span className="min-w-0 flex-1 truncate text-muted-foreground">{title}</span>
				{meta ? (
					<span className="shrink-0 text-[11.5px] whitespace-nowrap text-muted-foreground tabular-nums">
						{meta}
					</span>
				) : null}
			</div>
			{children}
		</section>
	);
};
