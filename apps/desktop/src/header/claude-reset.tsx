// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A Claude plan's resets in the usage popover: the ones you noted, or I
// have a reset… to note one, with Use a reset… beside it, which opens
// Claude's Usage page. A note takes two clicks: that, then until when. After
// a refill it asks once whether that used a noted reset. The card of an
// agent at its limit has the same Use a reset… button.

import { X } from "lucide-react";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { type Services, useServicesIfAny } from "@/app/services";
import { Button, buttonLook, IconButton } from "@/components/ui/button";
import { useFocusHandOff } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { FIELD, Label } from "@/settings/controls";
import type { Account, Timestamp } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import {
	afterRefill,
	CLAUDE_USAGE_URL,
	fullWithZone,
	MOST_RESETS,
	noteChoices,
	type NotedReset,
	noteHome,
	type NoteInput,
	noteLine,
	noteTitle,
	notedReset,
	refillLine,
	resetLogins,
	saveNote,
	usagePageTitle,
} from "@maxhq/shared/status/claude-reset";
import {
	resetCreditsLine,
	type ResetExpiryLine,
	resetExpiryLine,
} from "@maxhq/shared/status/reset-credits";
import { type Refills, type ResetVisits, resetVisits } from "@maxhq/shared/status/reset-visit";
import type { Subscription } from "@maxhq/shared/status/subscriptions";
import { accountWindows } from "@maxhq/shared/status/usage";
import type { ViewState } from "@maxhq/shared/view/replica";
import { localSnoozeDate, localSnoozeTime, resolveCustomSnooze } from "@maxhq/shared/view/snooze";

/** How much of a limit is used when the button stands out. */
const NEARLY_USED = 85;

/** The color of the line that says when resets expire. */
export const EXPIRY_TONE: Record<ResetExpiryLine["tone"], string> = {
	quiet: "text-muted-foreground",
	warn: "text-status-busy-text",
};

const visits = new WeakMap<Services, ResetVisits>();

/** The window's visits to Claude's Usage page. Coming back to the window checks the usage. */
const visitsOf = (services: Services): ResetVisits => {
	let found = visits.get(services);
	if (!found) {
		found = resetVisits({ source: services.source, view: services.view });
		visits.set(services, found);
		window.addEventListener("focus", found.returned);
	}
	return found;
};

/** No refills, for a row shown without services. */
const NO_REFILLS = createStore<Refills>(() => ({ refills: new Map() }));

/** Use a reset…, which opens Claude's Usage page in the browser. */
export const UseResetLink = ({
	account,
	logins,
	tone,
	size,
}: {
	/** The plan it's for, which says who to be signed in as there. */
	account: Account;
	/** The plan's logins, whose usage is checked once you're back. */
	logins: readonly Account[];
	tone: "primary" | "secondary";
	size: "sm" | "md";
}) => {
	const { t } = useI18n();
	const services = useServicesIfAny();
	return (
		<a
			href={CLAUDE_USAGE_URL}
			target="_blank"
			rel="noreferrer"
			title={usagePageTitle(account)}
			onClick={() => {
				if (services) visitsOf(services).opened(logins.map((login) => login.id));
			}}
			className={buttonLook({ tone, size })}
		>
			{t("Use a reset…")}
		</a>
	);
};

/**
 * Puts the focus on `first` as its part of the row opens, and hands it to
 * `onGone` once the part goes. The popover scrolls no further than the part
 * needs, where a plain focus centers it.
 */
const usePartFocus = (
	part: RefObject<HTMLElement | null>,
	first: RefObject<HTMLElement | null>,
	onGone: () => void
) => {
	useEffect(() => {
		first.current?.focus({ preventScroll: true });
		part.current?.scrollIntoView?.({ block: "nearest" });
	}, [part, first]);
	useFocusHandOff(part, onGone);
};

/** The form that picks a note's count, date and time, or changes or removes one. */
const NoteForm = ({
	noted,
	now,
	onSave,
	onCancel,
	onGone,
}: {
	noted: NotedReset | null;
	now: Timestamp;
	onSave: (input: NoteInput | null) => void;
	onCancel: () => void;
	/** Takes the focus once the form goes with it. */
	onGone: () => void;
}) => {
	const { t } = useI18n();
	const id = useId();
	const part = useRef<HTMLFormElement>(null);
	const field = useRef<HTMLInputElement>(null);
	usePartFocus(part, field, onGone);
	const [first] = useState(() => {
		const until = noted ? noted.note.expires_at : noteChoices(now)[0]!.until;
		return {
			// Remove stays while the note goes. The popover would take a press on
			// a button that's gone already for one outside it, and close.
			removes: noted !== null,
			count: String(noted?.note.count ?? 1),
			date: until == null ? "" : localSnoozeDate(new Date(until)),
			time: until == null ? "23:59" : localSnoozeTime(new Date(until)),
		};
	});
	const [count, setCount] = useState(first.count);
	const [date, setDate] = useState(first.date);
	const [time, setTime] = useState(first.time);
	const [error, setError] = useState(false);
	// With no date, the reset never expires.
	const until =
		date === "" ? null : resolveCustomSnooze({ mode: "date", date, time }, new Date(now));
	const fits = date === "" || until !== null;
	return (
		<form
			ref={part}
			aria-label={t("Your resets")}
			className="flex flex-col gap-2 rounded-[7px] border border-border bg-secondary/40 p-2.5"
			onKeyDown={(e) => {
				if (e.key !== "Escape") return;
				// It closes the form and leaves the popover open.
				e.stopPropagation();
				onCancel();
			}}
			onSubmit={(e) => {
				e.preventDefault();
				if (fits) onSave({ count: Number(count), until });
				else setError(true);
			}}
		>
			<div className="grid grid-cols-[64px_minmax(0,1fr)_92px] gap-2">
				<label className="flex min-w-0 flex-col gap-1" htmlFor={`${id}-count`}>
					<Label>{t("Resets")}</Label>
					<input
						id={`${id}-count`}
						type="number"
						required
						min={1}
						max={MOST_RESETS}
						step={1}
						value={count}
						onChange={(e) => setCount(e.target.value)}
						className={cn(FIELD, "tabular-nums")}
					/>
				</label>
				<label className="flex min-w-0 flex-col gap-1" htmlFor={`${id}-date`}>
					<Label>{t("Until")}</Label>
					<input
						id={`${id}-date`}
						ref={field}
						type="date"
						min={localSnoozeDate(new Date(now))}
						value={date}
						onChange={(e) => {
							setDate(e.target.value);
							setError(false);
						}}
						className={FIELD}
					/>
				</label>
				<label className="flex min-w-0 flex-col gap-1" htmlFor={`${id}-time`}>
					<Label>{t("Time")}</Label>
					<input
						id={`${id}-time`}
						type="time"
						required
						disabled={date === ""}
						value={time}
						onChange={(e) => {
							setTime(e.target.value);
							setError(false);
						}}
						className={FIELD}
					/>
				</label>
			</div>
			<p
				role={error ? "alert" : undefined}
				className={cn(
					"text-[11px]",
					error ? "text-status-error-text" : "text-muted-foreground"
				)}
			>
				{error
					? t("Choose a valid date and time in the future.")
					: until !== null
						? fullWithZone(until)
						: date === ""
							? t("No end date")
							: ""}
			</p>
			<div className="flex items-center gap-1.5">
				{first.removes ? (
					<Button tone="ghost" size="md" onClick={() => onSave(null)} className="mr-auto">
						{t("Remove")}
					</Button>
				) : null}
				<Button size="md" onClick={onCancel} className="ml-auto">
					{t("Cancel")}
				</Button>
				<Button type="submit" tone="primary" size="md">
					{t("Save")}
				</Button>
			</div>
		</form>
	);
};

/** Until when, in one more click: tonight, in a week, or a date you pick. */
const NoteChoices = ({
	now,
	onSave,
	onPick,
	onCancel,
	onGone,
}: {
	now: Timestamp;
	onSave: (input: NoteInput) => void;
	onPick: () => void;
	onCancel: () => void;
	/** Takes the focus once the choices go with it. */
	onGone: () => void;
}) => {
	const { t } = useI18n();
	const part = useRef<HTMLDivElement>(null);
	const soonest = useRef<HTMLButtonElement>(null);
	usePartFocus(part, soonest, onGone);
	return (
		<div
			ref={part}
			role="group"
			aria-label={t("Until when?")}
			className="flex flex-wrap items-center gap-1.5"
			onKeyDown={(e) => {
				if (e.key !== "Escape") return;
				// It closes the choices and leaves the popover open.
				e.stopPropagation();
				onCancel();
			}}
		>
			<span className="text-[11px] text-muted-foreground">{t("Until")}</span>
			{noteChoices(now).map((choice, i) => (
				<Button
					key={choice.id}
					ref={i === 0 ? soonest : undefined}
					size="sm"
					title={fullWithZone(choice.until)}
					onClick={() => onSave({ count: 1, until: choice.until })}
				>
					{choice.label}
				</Button>
			))}
			<Button size="sm" onClick={onPick}>
				{t("Pick a date…")}
			</Button>
			<IconButton icon={X} label={t("Cancel")} onClick={onCancel} className="ml-auto" />
		</div>
	);
};

/** Asks, once after a refill, whether that used one of the resets you noted. */
const UsedOne = ({
	count,
	onAnswer,
	onGone,
}: {
	count: number;
	onAnswer: (used: boolean) => void;
	/** Takes the focus once the question goes with it. */
	onGone: () => void;
}) => {
	const { t } = useI18n();
	const part = useRef<HTMLDivElement>(null);
	useFocusHandOff(part, onGone);
	return (
		<div ref={part} className="flex min-h-[22px] items-center gap-1.5">
			<span className="mr-auto text-[11px] text-foreground">
				{t("Did that use one of your {{count, number}} resets?", { count })}
			</span>
			<Button size="sm" onClick={() => onAnswer(true)}>
				{t("Yes")}
			</Button>
			<Button size="sm" onClick={() => onAnswer(false)}>
				{t("No")}
			</Button>
		</div>
	);
};

/** A Claude plan's resets, under its limits. Nothing for a plan with no subscription login. */
export const ClaudeResets = ({
	plan,
	view,
	now,
}: {
	plan: Subscription;
	view: ViewState;
	now: Timestamp;
}) => {
	const { t } = useI18n();
	const services = useServicesIfAny();
	const refills = useStore(services ? visitsOf(services).store : NO_REFILLS, (s) => s.refills);
	const [mode, setMode] = useState<"line" | "choose" | "edit">("line");
	// A press while a save is out does nothing. The button isn't disabled for
	// it, as that would drop the focus.
	const saving = useRef(false);
	const [failure, setFailure] = useState<string | null>(null);
	const button = useRef<HTMLButtonElement>(null);
	const backToLine = () => button.current?.focus();

	const { account } = plan;
	const logins = resetLogins(plan);
	if (logins.length === 0) return null;
	const reported = resetCreditsLine(account);
	const expiry = reported ? resetExpiryLine(account, now) : undefined;
	const noted = reported ? null : notedReset(view, logins, now);
	const home = noteHome(view, logins);
	const line = noted ? noteLine(noted.note, now) : null;
	const nearly = accountWindows(account).some((w) => (w.percent ?? 0) >= NEARLY_USED);

	const save = async (input: NoteInput | null) => {
		const login = noted?.login ?? home.login;
		if (!services || !login || saving.current) return;
		saving.current = true;
		const why = await saveNote(services.source, view, login, input);
		saving.current = false;
		setFailure(why);
		if (!why) setMode("line");
	};
	const close = () => {
		setMode("line");
		setFailure(null);
	};

	const refill = logins.map((login) => refills.get(login.id)).find(Boolean);
	const asked = noted?.note.refilled_at ?? null;
	const refilled = refillLine(view, refill, asked, now);
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex min-h-[22px] items-center justify-between gap-2">
				{reported ? (
					<span className="text-[11px] text-muted-foreground">{reported}</span>
				) : line ? (
					<button
						ref={button}
						type="button"
						title={noted ? noteTitle(noted.note) : undefined}
						aria-expanded={mode === "edit"}
						onClick={() => (mode === "edit" ? close() : setMode("edit"))}
						className={cn(
							"hit min-w-0 cursor-pointer rounded-sm text-left text-[11px] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
							EXPIRY_TONE[line.tone]
						)}
					>
						{line.text}
					</button>
				) : (
					<button
						ref={button}
						type="button"
						aria-expanded={mode !== "line"}
						disabled={home.blocked !== undefined}
						title={home.blocked}
						onClick={() => (mode === "line" ? setMode("choose") : close())}
						className="hit min-w-0 cursor-pointer rounded-sm text-left text-[11px] text-muted-foreground outline-none enabled:hover:text-foreground enabled:hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
					>
						{t("I have a reset…")}
					</button>
				)}
				<UseResetLink
					account={account}
					logins={logins}
					tone={nearly ? "primary" : "secondary"}
					size="sm"
				/>
			</div>
			{expiry ? (
				<p className={cn("text-[11px]", EXPIRY_TONE[expiry.tone])}>{expiry.text}</p>
			) : null}
			{mode === "choose" && !noted ? (
				<NoteChoices
					now={now}
					onSave={(input) => void save(input)}
					onPick={() => setMode("edit")}
					onCancel={close}
					onGone={backToLine}
				/>
			) : null}
			{mode === "edit" ? (
				<NoteForm
					noted={noted}
					now={now}
					onSave={(input) => void save(input)}
					onCancel={close}
					onGone={backToLine}
				/>
			) : null}
			{failure ? (
				<p role="alert" className="text-[11px] text-status-error-text">
					{failure}
				</p>
			) : null}
			{refilled ? (
				<p role="status" className="text-[11px] text-status-ready-text">
					{refilled}
				</p>
			) : null}
			{noted && asked !== null ? (
				<UsedOne
					count={noted.note.count}
					onAnswer={(used) => void save(afterRefill(noted.note, used))}
					onGone={backToLine}
				/>
			) : null}
		</div>
	);
};
