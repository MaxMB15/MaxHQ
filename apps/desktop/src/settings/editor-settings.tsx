// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Three cards kept on this Mac, since editors and keyboards belong to it:
// Open in, which editor the Open in button and file rows' buttons use, or
// none, Editor, how MaxHQ's own looks and saves, and Composer, what Enter does while an agent works and how the
// boxes you type prompts and notes in check spelling. Each change saves as
// you make it.

import { useEffect, useState } from "react";

import { useServices, useSteadyView } from "@/app/services";
import { draftByPref } from "@/changes/draft-pref";
import { setDefaultEditor, useDefaultEditor } from "@/agent-view/editor-prefs";
import { OWN_EDITOR, useEditors } from "@/agent-view/open-in";
import { type DefaultEditor, editorOptions, LAST_USED } from "@maxhq/shared/editor/open";
import { Switch } from "@/components/ui/switch";
import {
	autoSavePref,
	FONT_SIZES,
	fontSizePref,
	minimapPref,
	TAB_SIZES,
	tabSizePref,
	wordWrapPref,
} from "@/editor/prefs";
import { commandEnter } from "@/composer/footer";
import { type MissingDictionary, type SuggestionModel, useComposerNative } from "@/composer/native";
import { MODEL_MISSING } from "@/composer/suggestion";
import { setTypingPrefs, useTypingPrefs } from "@/composer/typing-prefs";
import { BUSY_SEND_WORDS, type BusySend } from "@maxhq/shared/composer/send";
import type { ModelState } from "@maxhq/shared/bindings";
import { draftByOptions, readDraftBy, writeDraftBy } from "@maxhq/shared/changes/drafting/writers";
import { SUGGEST_PAUSE, type SuggestReplies } from "@maxhq/shared/editor/typing";

import { Row, Section } from "./controls";
import { HeicRow } from "./heic-setting";
import { type Choice, SettingPicker } from "./setting-picker";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

// The picker's values: "last", "none", or "editor:" and an editor's id.
const valueOf = (choice: DefaultEditor): string =>
	choice.kind === "editor" ? `editor:${choice.id}` : choice.kind;

const choiceOf = (value: string): DefaultEditor => {
	if (value === "none") return { kind: "none" };
	if (value.startsWith("editor:")) return { kind: "editor", id: value.slice("editor:".length) };
	return LAST_USED;
};

/** The Open in card's labels, for the settings search. */
export const OPEN_IN_TERMS: readonly string[] = [
	"Editor",
	"Default editor",
	"Last used",
	"MaxHQ",
	"Cursor",
	"VS Code",
];

/** The Editor card's labels, for the settings search. */
export const EDITOR_TERMS: readonly string[] = [
	"Save by itself",
	"Text size",
	"Tab size",
	"Wrap long lines",
	"Minimap",
];

/** The Composer card's labels, for the settings search. */
export const COMPOSER_TERMS: readonly string[] = [
	"Typing",
	"While an agent works, Enter",
	"Queue",
	"Steer",
	"Check spelling",
	"Correct spelling automatically",
	"Suggest replies",
	"Wait before suggesting again",
	"Drafts of commit messages",
	"Convert HEIC photos to JPEG",
];

/** The Open in card. */
export const OpenInSettings = () => {
	useI18n();
	const services = useServices();
	const fixed = useDefaultEditor();
	const editors = useEditors();
	const options: Choice<string>[] = [
		{ value: valueOf(LAST_USED), label: translate("Last used") },
		{ value: valueOf({ kind: "editor", id: OWN_EDITOR.id }), label: OWN_EDITOR.label },
		...editorOptions(editors).map((e) => ({
			value: valueOf({ kind: "editor", id: e.id }),
			label: e.found ? e.label : translate("{{label}}, not found", { label: e.label }),
		})),
		{ value: valueOf({ kind: "none" }), label: translate("None") },
	];
	return (
		<Section title={translate("Open in")}>
			<Row
				title={translate("Default editor")}
				sub={translate(
					"Which editor the Open in button and the buttons on file rows use. If this Mac doesn't have the one you pick, they use the last one you opened. None hides the buttons."
				)}
			>
				<SettingPicker
					label={translate("Default editor")}
					value={valueOf(fixed)}
					options={options}
					onChange={(value) => setDefaultEditor(services, choiceOf(value))}
				/>
			</Row>
		</Section>
	);
};

/** The Editor card: how MaxHQ's own editor looks and saves. */
export const OwnEditorSettings = () => {
	useI18n();
	const services = useServices();
	const autoSave = autoSavePref.use(services);
	const fontSize = fontSizePref.use(services);
	const tabSize = tabSizePref.use(services);
	const minimap = minimapPref.use(services);
	const wordWrap = wordWrapPref.use(services);
	return (
		<Section title={translate("Editor")}>
			<Row
				title={translate("Save by itself")}
				sub={translate(
					"When a file you change here saves. Until it does, its tab has a dot, and the agents don't see your change."
				)}
			>
				<SettingPicker
					label={translate("Save by itself")}
					value={autoSave}
					options={[
						{ value: "off", label: translate("When I say so") },
						{ value: "pause", label: translate("A second after I stop typing") },
						{ value: "leave", label: translate("When I leave the file") },
					]}
					onChange={(value) => autoSavePref.set(services, value)}
				/>
			</Row>
			<Row
				title={translate("Text size")}
				sub={translate("How large the text of a file is, in pixels.")}
			>
				<SettingPicker
					label={translate("Text size")}
					value={String(fontSize)}
					options={FONT_SIZES.map((size) => ({
						value: String(size),
						label: String(size),
					}))}
					onChange={(value) => fontSizePref.set(services, Number(value))}
				/>
			</Row>
			<Row
				title={translate("Tab size")}
				sub={translate(
					"How many spaces wide a tab is, in a file whose own lines don't say. The line under a file changes it for that file."
				)}
			>
				<SettingPicker
					label={translate("Tab size")}
					value={String(tabSize)}
					options={TAB_SIZES.map((size) => ({
						value: String(size),
						label: String(size),
					}))}
					onChange={(value) => tabSizePref.set(services, Number(value))}
				/>
			</Row>
			<Row
				title={translate("Wrap long lines")}
				sub={translate("Shows a long line over several, in place of scrolling sideways.")}
			>
				<Switch
					aria-label={translate("Wrap long lines")}
					checked={wordWrap}
					onCheckedChange={(on) => wordWrapPref.set(services, on)}
				/>
			</Row>
			<Row
				title={translate("Minimap")}
				sub={translate("A small picture of the whole file at its right, to scroll by.")}
			>
				<Switch
					aria-label={translate("Minimap")}
					checked={minimap}
					onCheckedChange={(on) => minimapPref.set(services, on)}
				/>
			</Row>
		</Section>
	);
};

// What Command-Enter does instead, after the pick's own line.
const otherKey = (pick: BusySend): string =>
	pick === "queue"
		? translate("{{keyHint}} steers instead.", { keyHint: commandEnter() })
		: translate("{{keyHint}} queues instead.", { keyHint: commandEnter() });

/**
 * The languages you use that spell check has no dictionary for, asked each
 * time the card shows, so one you just installed drops off.
 */
const useMissingDictionaries = (): readonly MissingDictionary[] => {
	const native = useComposerNative();
	const [missing, setMissing] = useState<readonly MissingDictionary[]>([]);
	useEffect(() => {
		let live = true;
		native.missingDictionaries().then(
			(found) => {
				if (live) setMissing(found);
			},
			() => {}
		);
		return () => {
			live = false;
		};
	}, [native]);
	return missing;
};

// A language's name in the interface's language, or its tag when the
// browser can't name it.
const languageName = (tag: string, language: string): string => {
	try {
		return new Intl.DisplayNames([language], { type: "language" }).of(tag) ?? tag;
	} catch {
		return tag;
	}
};

/**
 * Where the model stands. Asking it loads it, so while suggestions are off
 * a Mac that may have one counts as ready. It looks again when you come
 * back from System Settings.
 */
const useModelState = (model: SuggestionModel, on: boolean): ModelState | null => {
	const [state, setState] = useState<ModelState | null>(null);
	useEffect(() => {
		let live = true;
		const look = () =>
			void model
				.supported()
				.then((yes) => (yes ? (on ? model.state() : "ready") : "none"))
				.then(
					(found) => live && setState(found),
					() => {}
				);
		look();
		window.addEventListener("focus", look);
		return () => {
			live = false;
			window.removeEventListener("focus", look);
		};
	}, [model, on]);
	return state;
};

/** The pauses to pick from, in milliseconds. */
const PAUSES = [SUGGEST_PAUSE.least, 1000, SUGGEST_PAUSE.start, 2000, 3000, SUGGEST_PAUSE.most];

/** Suggest replies, and how long you pause before it suggests again. */
const SuggestRows = ({
	model,
	choice,
	pause,
}: {
	model: SuggestionModel;
	choice: SuggestReplies;
	pause: number;
}) => {
	const services = useServices();
	const { language } = useI18n();
	const on = choice === "on";
	const state = useModelState(model, on);
	const note = state === null || state === "ready" ? null : MODEL_MISSING[state];
	const seconds = new Intl.NumberFormat(language, {
		style: "unit",
		unit: "second",
		unitDisplay: "long",
	});
	return (
		<>
			<Row
				title={translate("Suggest replies")}
				sub={
					<>
						{translate(
							"When an agent asks something, show a likely answer after the cursor. Tab takes it, and nothing is sent until you press Enter. It runs on the model that's part of macOS, so nothing leaves this Mac."
						)}
						{note && <span className="block">{translate(note)}</span>}
						{state === "off" && (
							<button
								type="button"
								className="block cursor-pointer rounded-[4px] font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
								onClick={() => void model.openSettings().catch(() => {})}
							>
								{translate("Open System Settings")}
							</button>
						)}
					</>
				}
			>
				<Switch
					aria-label={translate("Suggest replies")}
					checked={on}
					disabled={!on && state !== "ready"}
					onCheckedChange={(next) =>
						setTypingPrefs(services, { suggestReplies: next ? "on" : "off" })
					}
				/>
			</Row>
			<Row
				title={translate("Wait before suggesting again")}
				sub={translate(
					"How long you stop typing before it suggests again. The first one is there when the agent finishes."
				)}
			>
				<SettingPicker
					label={translate("Wait before suggesting again")}
					value={String(pause)}
					options={[...new Set([...PAUSES, pause])]
						.toSorted((a, b) => a - b)
						.map((ms) => ({ value: String(ms), label: seconds.format(ms / 1000) }))}
					onChange={(value) => setTypingPrefs(services, { suggestPause: Number(value) })}
					className="w-[180px]"
				/>
			</Row>
		</>
	);
};

/** Who writes a draft when you click Draft in a commit or a pull request. */
const DraftsRow = ({ computer }: { computer: boolean }) => {
	const services = useServices();
	const by = draftByPref.use(services);
	const view = useSteadyView();
	const options = draftByOptions(view, computer);
	return (
		<Row
			title={translate("Drafts of commit messages")}
			sub={translate(
				"Who writes when you click Draft in a commit or a pull request. The model in macOS is free and private. An account uses its smallest model and counts toward your plan. You always read the text before it's used."
			)}
		>
			<SettingPicker
				label={translate("Drafts of commit messages")}
				value={writeDraftBy(by)}
				options={options.map(({ by, name }) => ({ value: writeDraftBy(by), label: name }))}
				onChange={(value) => draftByPref.set(services, readDraftBy(value))}
			/>
		</Row>
	);
};

/**
 * The Composer card: what Enter does while an agent works, Check spelling,
 * Correct spelling automatically, which needs it, and on a Mac the HEIC
 * switch.
 */
export const ComposerSettings = () => {
	const { language } = useI18n();
	const services = useServices();
	const { checkSpelling, correctSpelling, busySend, suggestReplies, suggestPause } =
		useTypingPrefs();
	const native = useComposerNative();
	// Only macOS fixes words as you type. Elsewhere the switch stays, off,
	// with the reason.
	const corrects = native.correctsSpelling();
	const missing = useMissingDictionaries();
	return (
		<Section title={translate("Composer")}>
			<Row
				title={translate("While an agent works, Enter")}
				sub={`${BUSY_SEND_WORDS[busySend].line} ${otherKey(busySend)}`}
			>
				<SettingPicker
					label={translate("While an agent works, Enter")}
					value={busySend}
					options={(["queue", "steer"] as const).map((value) => ({
						value,
						label: BUSY_SEND_WORDS[value].label,
					}))}
					onChange={(value) => setTypingPrefs(services, { busySend: value })}
				/>
			</Row>
			<Row
				title={translate("Check spelling")}
				sub={
					<>
						{translate(
							"Underline misspelled words in the composer and in notes, with the Mac's guesses on a right-click."
						)}
						{missing.map((dictionary) => (
							<span key={dictionary.language} className="block">
								{translate(
									"Spell check has no dictionary for {{language}}. Install the {{package}} package to add one.",
									{
										language: languageName(dictionary.language, language),
										package: dictionary.package,
									}
								)}
							</span>
						))}
					</>
				}
			>
				<Switch
					aria-label={translate("Check spelling")}
					checked={checkSpelling}
					onCheckedChange={(on) => setTypingPrefs(services, { checkSpelling: on })}
				/>
			</Row>
			<Row
				title={translate("Correct spelling automatically")}
				sub={
					corrects
						? translate(
								"Let macOS fix words, curl quotes and expand text replacements as you type, by its own keyboard settings. Needs Check spelling."
							)
						: translate("Only on macOS, where the system fixes words as you type.")
				}
			>
				<Switch
					aria-label={translate("Correct spelling automatically")}
					checked={corrects && checkSpelling && correctSpelling}
					disabled={!corrects || !checkSpelling}
					onCheckedChange={(on) => setTypingPrefs(services, { correctSpelling: on })}
				/>
			</Row>
			{native.model && (
				<SuggestRows model={native.model} choice={suggestReplies} pause={suggestPause} />
			)}
			<DraftsRow computer={native.model !== undefined} />
			<HeicRow />
		</Section>
	);
};
