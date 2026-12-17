// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Keyboard card: what the usual copy, cut and paste keys do, and the
// keys that do the other, raw text until you turn it around. Each of those
// rows' key is a button that records a new one: press it, then the keys,
// or Esc to keep the old one. A key the app or the system already uses
// shows what it did, since the keys set here are heard first. Reset to
// default puts everything back. It's all this computer's, like the typing
// settings, see raw-clipboard/prefs.ts.

import { useEffect, useRef, useState } from "react";

import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { cn } from "@/lib/utils";
import { KEY_RECORDER } from "@/raw-clipboard/actions";
import { conflictsOf } from "@/raw-clipboard/conflicts";
import {
	DEFAULT_FORMS,
	type Form,
	otherForm,
	otherLabel,
	usualKey,
	type UsualForms,
} from "@/raw-clipboard/forms";
import {
	chordHint,
	chordOf,
	type ClipboardEdit,
	DEFAULT_RAW_KEYS,
	RAW_EDITS,
	type RawKeys,
	sameChord,
	validChord,
} from "@/raw-clipboard/keys";
import {
	resetClipboardPrefs,
	setRawKey,
	setUsualForms,
	useRawKeys,
	useUsualForms,
} from "@/raw-clipboard/prefs";

import { Row, SECONDARY, Section, SEG, SEG_ITEM } from "./controls";

/** The labels on the card, as their keys, for the search and the guide. */
export const KEYBOARD_TERMS: readonly string[] = [
	"Keyboard",
	"Copy and cut",
	"Paste",
	"Formatted",
	"Raw text",
	"Copy as raw text",
	"Cut as raw text",
	"Paste as raw text",
	"Copy with formatting",
	"Cut with formatting",
	"Paste with formatting",
	"Reset to default",
];

/** What the line under a key's name says, by what the key does. */
const HINT: Record<Form, Record<ClipboardEdit, () => string>> = {
	raw: {
		copy: () =>
			translate(
				"Plain text only. Markdown copies as it was written, with links as [text](url)."
			),
		cut: () =>
			translate("Copies as raw text, then deletes the selection. Only where you can type."),
		paste: () =>
			translate(
				"Types the clipboard's plain text as it is, with no pills, files or formatting made of it."
			),
	},
	formatted: {
		copy: () => translate("Keeps the formatting, and pills and visuals as they are."),
		cut: () =>
			translate(
				"Copies with formatting, then deletes the selection. Only where you can type."
			),
		paste: () =>
			translate("Pastes everything the clipboard holds, with pills, visuals and links."),
	},
};

const FORMS: readonly Form[] = ["formatted", "raw"];

const formLabel = (form: Form): string =>
	form === "raw" ? translate("Raw text") : translate("Formatted");

/** A row that picks what the usual keys do, for copy and cut or for paste. */
const UsualRow = ({
	title,
	sub,
	value,
	onPick,
}: {
	title: string;
	sub: string;
	value: Form;
	onPick: (form: Form) => void;
}) => {
	useI18n();
	return (
		<Row title={title} sub={sub}>
			<div role="group" aria-label={title} className={SEG}>
				{FORMS.map((form) => (
					<button
						key={form}
						type="button"
						aria-pressed={value === form}
						className={SEG_ITEM}
						onClick={() => onPick(form)}
					>
						{formLabel(form)}
					</button>
				))}
			</div>
		</Row>
	);
};

const Kbd = ({ children }: { children: string }) => (
	<kbd className="rounded-[4px] border border-input bg-subpanel px-[6px] py-px font-mono text-[11.5px] text-foreground">
		{children}
	</kbd>
);

/** The button that shows a key and records a new one. */
const KeyRecorder = ({
	edit,
	label,
	keys,
}: {
	edit: ClipboardEdit;
	label: string;
	keys: RawKeys;
}) => {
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

const KeyRow = ({
	edit,
	keys,
	forms,
}: {
	edit: ClipboardEdit;
	keys: RawKeys;
	forms: UsualForms;
}) => {
	useI18n();
	const label = otherLabel(edit, forms);
	const conflicts = conflictsOf(edit, keys, forms);
	return (
		<Row
			title={label}
			sub={
				<>
					{HINT[otherForm(edit, forms)][edit]()}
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
							{translate("This key takes it first.")}
						</span>
					) : null}
				</>
			}
		>
			<KeyRecorder edit={edit} label={label} keys={keys} />
		</Row>
	);
};

/** The Keyboard card. */
export const KeyboardSettings = () => {
	useI18n();
	const keys = useRawKeys();
	const forms = useUsualForms();
	const changed =
		forms.copy !== DEFAULT_FORMS.copy ||
		forms.paste !== DEFAULT_FORMS.paste ||
		RAW_EDITS.some((edit) => !sameChord(keys[edit], DEFAULT_RAW_KEYS[edit]));
	return (
		<Section title={translate("Keyboard")} hint={translate("Copy, cut and paste")}>
			<UsualRow
				title={translate("Copy and cut")}
				sub={translate(
					"Whether {{copy}} and {{cut}} keep formatting. The keys below do the opposite.",
					{
						copy: chordHint(usualKey("copy")),
						cut: chordHint(usualKey("cut")),
					}
				)}
				value={forms.copy}
				onPick={(copy) => setUsualForms({ copy })}
			/>
			<UsualRow
				title={translate("Paste")}
				sub={translate(
					"Whether {{paste}} keeps formatting. Pictures and files paste either way.",
					{
						paste: chordHint(usualKey("paste")),
					}
				)}
				value={forms.paste}
				onPick={(paste) => setUsualForms({ paste })}
			/>
			{RAW_EDITS.map((edit) => (
				<KeyRow key={edit} edit={edit} keys={keys} forms={forms} />
			))}
			<Row
				title={translate("Reset to default")}
				sub={translate(
					"{{copy}}, {{cut}} and {{paste}} for raw text, and the usual keys with formatting.",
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
					onClick={resetClipboardPrefs}
				>
					{translate("Reset to default")}
				</button>
			</Row>
		</Section>
	);
};
