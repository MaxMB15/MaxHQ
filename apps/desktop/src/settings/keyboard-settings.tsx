// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Keyboard card: the keys that copy, cut and paste as raw text. Each
// row's key is a button that records a new one: press it, then the keys,
// or Esc to keep the old one. A key the app or the system already uses
// shows what it did, since the raw text keys are heard first. Reset to
// default puts all three back. They're this computer's, like the typing
// settings, see raw-clipboard/prefs.ts.

import { useEffect, useRef, useState } from "react";

import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { cn } from "@/lib/utils";
import { KEY_RECORDER, rawLabel } from "@/raw-clipboard/actions";
import { conflictsOf } from "@/raw-clipboard/conflicts";
import {
	chordHint,
	chordOf,
	DEFAULT_RAW_KEYS,
	RAW_EDITS,
	type RawEdit,
	type RawKeys,
	sameChord,
	validChord,
} from "@/raw-clipboard/keys";
import { resetRawKeys, setRawKey, useRawKeys } from "@/raw-clipboard/prefs";

import { Row, SECONDARY, Section } from "./controls";

/** The labels on the card, as their keys, for the search and the guide. */
export const KEYBOARD_TERMS: readonly string[] = [
	"Keyboard",
	"Raw text",
	"Copy as raw text",
	"Cut as raw text",
	"Paste as raw text",
	"Reset to default",
];

/** What each row's line under its name says. */
const HINT: Record<RawEdit, () => string> = {
	copy: () =>
		translate("Plain text only. Markdown copies as it was written, with links as [text](url)."),
	cut: () =>
		translate("Copies as raw text, then deletes the selection. Only where you can type."),
	paste: () =>
		translate(
			"Types the clipboard's plain text as it is, with no pills, files or formatting made of it."
		),
};

const Kbd = ({ children }: { children: string }) => (
	<kbd className="rounded-[4px] border border-input bg-subpanel px-[6px] py-px font-mono text-[11.5px] text-foreground">
		{children}
	</kbd>
);

/** The button that shows a key and records a new one. */
const KeyRecorder = ({ edit, keys }: { edit: RawEdit; keys: RawKeys }) => {
	useI18n();
	const [recording, setRecording] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const button = useRef<HTMLButtonElement>(null);

	// While it records, every key is its own, ahead of the page's shortcuts
	// and the dialog's Esc.
	useEffect(() => {
		if (!recording) return;
		const onKey = (event: KeyboardEvent) => {
			event.preventDefault();
			event.stopPropagation();
			const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
			if (event.key === "Escape" && plain) {
				setRecording(false);
				setProblem(null);
				return;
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
			setRawKey(edit, chord);
			setRecording(false);
			setProblem(null);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [recording, edit]);

	const hint = chordHint(keys[edit]);
	return (
		<span className="flex flex-col items-end gap-1">
			<button
				ref={button}
				type="button"
				{...{ [KEY_RECORDER]: recording ? "recording" : "" }}
				aria-label={translate("Change the key for {{what}}, now {{keys}}", {
					what: rawLabel(edit),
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
				className={cn(
					SECONDARY,
					"min-w-[132px] gap-2",
					recording && "border-primary shadow-focus"
				)}
			>
				{recording ? (
					<span className="text-muted-foreground">
						{translate("Press the new keys…")}
					</span>
				) : (
					<Kbd>{hint}</Kbd>
				)}
			</button>
			{recording ? (
				<span className="text-[11px] text-muted-foreground">
					{problem ?? translate("Esc keeps the old one.")}
				</span>
			) : null}
		</span>
	);
};

const KeyRow = ({ edit, keys }: { edit: RawEdit; keys: RawKeys }) => {
	useI18n();
	const conflicts = conflictsOf(edit, keys);
	return (
		<Row
			title={rawLabel(edit)}
			sub={
				<>
					{HINT[edit]()}
					{conflicts.length > 0 ? (
						// Each use as a tag of its own, since their names hold commas.
						<span
							role="note"
							className="mt-1 flex flex-wrap items-center gap-1 text-status-busy-text"
						>
							{translate("Already used for")}
							{conflicts.map((what) => (
								<span
									key={what}
									className="rounded-[4px] border border-status-busy/45 bg-status-busy/12 px-1"
								>
									{what}
								</span>
							))}
							{translate("The raw text key takes it first.")}
						</span>
					) : null}
				</>
			}
		>
			<KeyRecorder edit={edit} keys={keys} />
		</Row>
	);
};

/** The Keyboard card. */
export const KeyboardSettings = () => {
	useI18n();
	const keys = useRawKeys();
	const changed = RAW_EDITS.some((edit) => !sameChord(keys[edit], DEFAULT_RAW_KEYS[edit]));
	return (
		<Section title={translate("Keyboard")} hint={translate("Raw text")}>
			{RAW_EDITS.map((edit) => (
				<KeyRow key={edit} edit={edit} keys={keys} />
			))}
			<Row
				title={translate("Reset to default")}
				sub={translate(
					"{{copy}}, {{cut}} and {{paste}}. The usual copy, cut and paste keys keep working.",
					{
						copy: chordHint(DEFAULT_RAW_KEYS.copy),
						cut: chordHint(DEFAULT_RAW_KEYS.cut),
						paste: chordHint(DEFAULT_RAW_KEYS.paste),
					}
				)}
			>
				<button
					type="button"
					className={SECONDARY}
					disabled={!changed}
					onClick={resetRawKeys}
				>
					{translate("Reset to default")}
				</button>
			</Row>
		</Section>
	);
};
