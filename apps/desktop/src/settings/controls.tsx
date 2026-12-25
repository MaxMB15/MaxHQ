// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The pieces the settings screens share: a card with a header and a tag
// for where it applies, a part of a card, a row with its words on the
// left, buttons, fields, the note that says how a save went, a copy icon
// for an error's words, and a button that asks once more before it does
// anything.

import { createContext, type ReactNode, useContext, useState } from "react";

import { CopyIcon } from "@/components/copy-field";
import { buttonLook } from "@/components/ui/button";
import { useAskFocus } from "@/lib/focus";
import { cn } from "@/lib/utils";

import type { Note } from "./result";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

// The looks of `Button` at its largest, for a button that spells itself out.
/** The button that does the form's job. */
export const PRIMARY = buttonLook({ tone: "primary" });

/** Any other button. */
export const SECONDARY = buttonLook();

/** A button that throws something away. */
export const DANGER = buttonLook({ tone: "danger" });

/** A text field. */
export const FIELD =
	"h-8 w-full rounded-[7px] border border-border bg-subpanel px-2.5 text-[12.5px] text-foreground outline-none placeholder:text-subtle-foreground focus:border-primary focus:shadow-focus disabled:opacity-60";

/** A row of small buttons that picks one of a few, such as a device. */
export const SEG =
	"flex w-fit max-w-full flex-wrap gap-0.5 rounded-[7px] border border-border bg-subpanel p-0.5";

/** One button of a `SEG` row, on while pressed or active. */
export const SEG_ITEM =
	"h-[22px] max-w-full cursor-pointer truncate rounded-[5px] px-[9px] text-[11.5px] text-secondary-foreground hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground data-active:bg-secondary data-active:text-foreground";

/** A field's name above it. */
export const Label = ({ children }: { children: ReactNode }) => {
	useI18n();
	return <span className="text-[11.5px] font-[550] text-secondary-foreground">{children}</span>;
};

/**
 * Where the cards inside apply: "This Mac" or "Every device". A group gives
 * each of its cards one. A device's settings, whose name stays on top, and a
 * view of its own give none.
 */
export const CardScope = createContext<string | null>(null);

/** A card with a title, its tag for where it applies, and an optional hint. */
export const Section = ({
	title,
	hint,
	label,
	id,
	children,
	className,
}: {
	title: string;
	hint?: ReactNode;
	/** The name a screen reader hears, when it isn't the title. */
	label?: string;
	/** The element's ID, for the settings search to scroll to. */
	id?: string;
	children: ReactNode;
	className?: string;
}) => {
	useI18n();
	const scope = useContext(CardScope);
	return (
		<section
			id={id}
			aria-label={label ?? title}
			className={cn(
				"scroll-mt-3 overflow-hidden rounded-[11px] border border-track bg-card [&>header+*]:border-t-0",
				className
			)}
		>
			{/* What doesn't fit beside the title goes under it as a whole. */}
			<header className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-4 pt-3 pb-1.5">
				<h3 className="max-w-full flex-[1_0_auto] text-[11px] font-[650] tracking-[0.04em] text-muted-foreground uppercase">
					{title}
				</h3>
				{hint || scope ? (
					<div className="ml-auto flex max-w-full items-center gap-2">
						{hint ? (
							<span className="selectable min-w-0 text-right text-[11.5px] text-muted-foreground">
								{hint}
							</span>
						) : null}
						{scope ? (
							<span className="shrink-0 rounded-full border border-input px-[7px] py-px text-[10.5px] text-secondary-foreground">
								{scope}
							</span>
						) : null}
					</div>
				) : null}
			</header>
			{children}
		</section>
	);
};

/**
 * A part of a card under its own small heading, such as Snooze options in
 * the Sidebar card.
 */
export const Part = ({
	title,
	hint,
	label,
	children,
}: {
	title: string;
	hint?: ReactNode;
	/** The name a screen reader hears, when it isn't the title. */
	label?: string;
	children: ReactNode;
}) => {
	useI18n();
	return (
		<section
			aria-label={label ?? title}
			data-setting={title}
			className="border-t border-sidebar-border [&>header+*]:border-t-0"
		>
			<header className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 pt-3 pb-1">
				<h4 className="max-w-full flex-[1_0_auto] text-[12.5px] font-[600] text-foreground">
					{title}
				</h4>
				{hint ? (
					<span className="selectable ml-auto max-w-full text-right text-[11.5px] text-muted-foreground">
						{hint}
					</span>
				) : null}
			</header>
			{children}
		</section>
	);
};

/** How a save went. A note that passes fades by itself. */
export const StatusNote = ({ note, className }: { note: Note | null; className?: string }) => {
	useI18n();
	return note ? (
		<span
			role="status"
			className={cn(
				"selectable text-[11.5px]",
				note.error ? "text-status-error-text" : "text-muted-foreground",
				note.passing && "animate-[mx-pass_2s_linear_forwards]",
				className
			)}
		>
			{note.text}
		</span>
	) : null;
};

/**
 * One row in a card: its name and what it means, then its control. The line
 * under the name often holds a value, such as an address or an error, so it
 * selects. The name doesn't. The words keep room for 24 letters a line, and
 * a control too wide to leave them that goes under them. The row says itself
 * how its last save went:
 * under the control in the room the row has there, so nothing moves, or
 * for one that failed, in full under its own words. The settings search
 * finds a row on its card by its name.
 */
export const Row = ({
	title,
	sub,
	note,
	children,
	className,
}: {
	title: ReactNode;
	sub?: ReactNode;
	/** How the last save of what's in the row went. */
	note?: Note | null;
	children?: ReactNode;
	className?: string;
}) => {
	useI18n();
	return (
		<div
			data-setting={typeof title === "string" ? title : undefined}
			className={cn(
				"flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-sidebar-border px-4 py-3 first:border-t-0",
				className
			)}
		>
			<div className="flex min-w-0 flex-[1_1_24ch] flex-col gap-0.5">
				<span className="text-[12.5px] wrap-anywhere text-foreground">{title}</span>
				{sub ? (
					<span className="selectable text-xs wrap-anywhere text-muted-foreground">
						{sub}
					</span>
				) : null}
				{note?.error ? <StatusNote note={note} /> : null}
			</div>
			{children ? (
				<div className="relative ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2.5">
					{children}
					{note && !note.error ? (
						<StatusNote
							note={note}
							className="absolute top-full right-0 text-[11px] leading-3 whitespace-nowrap"
						/>
					) : null}
				</div>
			) : null}
		</div>
	);
};

/**
 * A copy icon after an error's words, for a report or a search, so a long
 * error copies whole without a drag across it.
 */
export const ErrorCopy = ({ text }: { text: string }) => {
	useI18n();
	return (
		<CopyIcon text={text} label={translate("Copy error")} className="-my-1 ml-1 size-[18px]" />
	);
};

/**
 * A button that asks once more before it acts: the first click shows the
 * question with a second button that goes ahead, and a Keep button that
 * puts things back, as Esc does. Keep has the focus while it asks, and the
 * button has it back after.
 */
export const ConfirmButton = ({
	label,
	question,
	confirm,
	onConfirm,
	disabled,
	name,
}: {
	label: string;
	question: string;
	confirm: string;
	onConfirm: () => void;
	disabled?: boolean;
	/** What a screen reader hears for the button, when its label alone doesn't say what it's about. */
	name?: string;
}) => {
	useI18n();
	const [asking, setAsking] = useState(false);
	const { ask, button } = useAskFocus<HTMLButtonElement>(asking);
	const answer = () => setAsking(false);
	if (!asking) {
		return (
			<button
				ref={button}
				type="button"
				className={SECONDARY}
				aria-label={name}
				disabled={disabled}
				onClick={() => setAsking(true)}
			>
				{label}
			</button>
		);
	}
	return (
		<span
			className="flex items-center gap-2"
			onKeyDown={(e) => {
				if (e.key !== "Escape") return;
				// The window behind the question stays as it is.
				e.preventDefault();
				e.stopPropagation();
				answer();
			}}
		>
			<span className="text-[11.5px] text-secondary-foreground">{question}</span>
			<button ref={ask} type="button" className={SECONDARY} onClick={answer}>
				{translate("Keep")}
			</button>
			<button
				type="button"
				className={DANGER}
				disabled={disabled}
				onClick={() => {
					answer();
					onConfirm();
				}}
			>
				{confirm}
			</button>
		</span>
	);
};
