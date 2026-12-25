// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The button that shows a key and records a new one: press it, then the
// keys, or Esc to keep the old one. Where a shortcut may go without a key,
// Backspace takes it off. The uses a new key already has show beside it, by
// name.

import { type ReactNode, useEffect, useRef, useState } from "react";

import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { cn } from "@/lib/utils";

import { type Chord, chordOf, validChord } from "./chord";

/**
 * What marks a button that records a key. While one's value is
 * `recording`, every key press is its own.
 */
const KEY_RECORDER = "data-key-recorder";

/** Whether a button records a key now, so no key does anything else. */
export const recordingKey = (): boolean =>
	document.querySelector(`[${KEY_RECORDER}="recording"]`) !== null;

/** The button. `children` shows the key it has, or that it has none. */
export const KeyRecorder = ({
	label,
	hint,
	onRecord,
	onClear,
	className,
	children,
}: {
	/** What the key does. */
	label: string;
	/** The key it has, in words for a screen reader. */
	hint: string;
	onRecord: (chord: Chord) => void;
	/** Takes the key off, where the shortcut may go without one. */
	onClear?: () => void;
	className: string;
	children: ReactNode;
}) => {
	useI18n();
	const [recording, setRecording] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const button = useRef<HTMLButtonElement>(null);
	const latest = useRef({ onRecord, onClear });
	useEffect(() => {
		latest.current = { onRecord, onClear };
	});

	// While it records, every key is its own, ahead of the page's shortcuts
	// and the dialog's Esc.
	useEffect(() => {
		if (!recording) return;
		const stop = () => {
			setRecording(false);
			setProblem(null);
		};
		const onKey = (event: KeyboardEvent) => {
			event.preventDefault();
			event.stopPropagation();
			const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
			if (event.key === "Escape" && plain) return stop();
			if (event.key === "Backspace" && plain && latest.current.onClear) {
				latest.current.onClear();
				return stop();
			}
			const chord = chordOf(event);
			if (!chord) return;
			if (!validChord(chord)) {
				setProblem(
					translate(
						"Hold Control, Option or Command with a letter, a digit or a punctuation key."
					)
				);
				return;
			}
			latest.current.onRecord(chord);
			stop();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [recording]);

	return (
		<span className="flex flex-col items-end gap-1">
			<button
				ref={button}
				type="button"
				{...{ [KEY_RECORDER]: recording ? "recording" : "" }}
				aria-label={translate("Change the key for {{what}}, now {{keys}}", {
					what: label,
					keys: hint,
				})}
				aria-pressed={recording}
				onClick={() => {
					setProblem(null);
					setRecording((now) => !now);
					// A click doesn't focus a button in every webview, and the
					// recorder stops when focus leaves it.
					button.current?.focus();
				}}
				onBlur={() => {
					setRecording(false);
					setProblem(null);
				}}
				className={cn(className, recording && "border-primary shadow-focus")}
			>
				{recording ? (
					<span className="text-muted-foreground">
						{translate("Press the new keys…")}
					</span>
				) : (
					children
				)}
			</button>
			{recording ? (
				<span className="text-[11px] text-muted-foreground">
					{problem ??
						(onClear
							? translate("Esc keeps the old one, Backspace takes it off.")
							: translate("Esc keeps the old one."))}
				</span>
			) : null}
		</span>
	);
};

/**
 * What else a key does, each use as a tag of its own, since their names hold
 * commas. The key takes it over, unless it `yields`.
 */
export const KeyConflicts = ({
	uses,
	yields = false,
}: {
	uses: readonly string[];
	yields?: boolean;
}) => {
	useI18n();
	if (uses.length === 0) return null;
	return (
		<span role="note" className="mt-1 flex flex-wrap items-center gap-1 text-status-busy-text">
			{translate("Already used for")}
			{uses.map((what) => (
				<span
					key={what}
					className="rounded-[4px] border border-status-busy/45 bg-status-busy/12 px-1"
				>
					{what}
				</span>
			))}
			{yields
				? translate("That comes first, so pick another key.")
				: translate("This key takes it first.")}
		</span>
	);
};
