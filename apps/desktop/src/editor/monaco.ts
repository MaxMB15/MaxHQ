// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The one way to Monaco. Nothing else imports it, its types included, so what
// it's made of can change here alone: its colors, its theme, its languages,
// the keys it leaves to the app and the names its files go by. It's four
// megabytes, so it loads when the first editor is on its way, and pointing at
// a button that opens one starts that. Its services for TypeScript, JSON, CSS
// and HTML stay out: without a project's packages they'd underline code
// that's right.

import type * as Api from "monaco-editor/editor";
import type { editor, IDisposable, languages } from "monaco-editor/editor";
import type { HighlighterCore } from "shiki/core";

import { currentTheme } from "@/app/theme";

import { EDITOR_GRAMMARS, type EditorLanguage, languageId } from "./languages";
import { themeFrom, themeName } from "./theme";

export type { editor, IDisposable };

/** Monaco's own API. */
export type Monaco = typeof Api;

/** Monaco, and its languages. */
export type Core = {
	readonly monaco: Monaco;
	/** Loads a language's grammar, brackets and comments, and gives its ID. */
	readonly loadLanguage: (language: EditorLanguage) => Promise<string>;
};

/** Text with no language. */
export const PLAIN = "plaintext";

type Rules = () => Promise<languages.LanguageConfiguration>;

const PAIRS = [
	{ open: "{", close: "}" },
	{ open: "[", close: "]" },
	{ open: "(", close: ")" },
	{ open: '"', close: '"', notIn: ["string"] },
];

const simple =
	(comments?: languages.CommentRule): Rules =>
	async () => ({
		...(comments ? { comments } : {}),
		brackets: [
			["{", "}"],
			["[", "]"],
			["(", ")"],
		],
		autoClosingPairs: PAIRS,
		surroundingPairs: [...PAIRS, { open: "'", close: "'" }],
	});

const HASH = simple({ lineComment: "#" });
const TAGS = () => import("monaco-editor/languages/definitions/html/html.js").then((m) => m.conf);
const SCRIPT = () =>
	import("monaco-editor/languages/definitions/typescript/typescript.js").then((m) => m.conf);

// The brackets, comments and indents of each language, which Monaco ships.
const RULES: Readonly<Record<EditorLanguage, Rules>> = {
	c: () => import("monaco-editor/languages/definitions/cpp/cpp.js").then((m) => m.conf),
	cpp: () => import("monaco-editor/languages/definitions/cpp/cpp.js").then((m) => m.conf),
	csharp: () =>
		import("monaco-editor/languages/definitions/csharp/csharp.js").then((m) => m.conf),
	css: () => import("monaco-editor/languages/definitions/css/css.js").then((m) => m.conf),
	diff: simple(),
	dockerfile: HASH,
	go: () => import("monaco-editor/languages/definitions/go/go.js").then((m) => m.conf),
	graphql: HASH,
	hcl: HASH,
	html: TAGS,
	ini: simple({ lineComment: ";" }),
	java: () => import("monaco-editor/languages/definitions/java/java.js").then((m) => m.conf),
	javascript: SCRIPT,
	json: simple(),
	jsonc: simple({ lineComment: "//", blockComment: ["/*", "*/"] }),
	jsx: SCRIPT,
	kotlin: () =>
		import("monaco-editor/languages/definitions/kotlin/kotlin.js").then((m) => m.conf),
	lua: () => import("monaco-editor/languages/definitions/lua/lua.js").then((m) => m.conf),
	make: HASH,
	markdown: () =>
		import("monaco-editor/languages/definitions/markdown/markdown.js").then((m) => m.conf),
	nix: simple({ lineComment: "#", blockComment: ["/*", "*/"] }),
	php: () => import("monaco-editor/languages/definitions/php/php.js").then((m) => m.conf),
	powershell: () =>
		import("monaco-editor/languages/definitions/powershell/powershell.js").then((m) => m.conf),
	proto: simple({ lineComment: "//", blockComment: ["/*", "*/"] }),
	python: () =>
		import("monaco-editor/languages/definitions/python/python.js").then((m) => m.conf),
	ruby: () => import("monaco-editor/languages/definitions/ruby/ruby.js").then((m) => m.conf),
	rust: () => import("monaco-editor/languages/definitions/rust/rust.js").then((m) => m.conf),
	scss: () => import("monaco-editor/languages/definitions/scss/scss.js").then((m) => m.conf),
	shellscript: () =>
		import("monaco-editor/languages/definitions/shell/shell.js").then((m) => m.conf),
	sql: () => import("monaco-editor/languages/definitions/sql/sql.js").then((m) => m.conf),
	svelte: TAGS,
	swift: () => import("monaco-editor/languages/definitions/swift/swift.js").then((m) => m.conf),
	toml: HASH,
	tsx: SCRIPT,
	typescript: SCRIPT,
	vue: TAGS,
	xml: () => import("monaco-editor/languages/definitions/xml/xml.js").then((m) => m.conf),
	yaml: () => import("monaco-editor/languages/definitions/yaml/yaml.js").then((m) => m.conf),
};

// The keys Monaco leaves to the app. With the cursor in an editor its own
// keys win, but for these: they do the same thing everywhere in the app, or
// the editor's own shortcuts take them.
const freeKeys = ({ editor, KeyCode, KeyMod: { CtrlCmd, Shift, Alt } }: Monaco): void => {
	const free = [
		// Everywhere in the app: the palette, its other keys, the tabs and the zoom.
		CtrlCmd | KeyCode.KeyK,
		CtrlCmd | KeyCode.KeyJ,
		CtrlCmd | KeyCode.KeyN,
		CtrlCmd | KeyCode.KeyT,
		CtrlCmd | Shift | KeyCode.KeyT,
		CtrlCmd | KeyCode.Comma,
		CtrlCmd | Shift | KeyCode.BracketLeft,
		CtrlCmd | Shift | KeyCode.BracketRight,
		CtrlCmd | Alt | KeyCode.LeftArrow,
		CtrlCmd | Alt | KeyCode.RightArrow,
		CtrlCmd | Shift | KeyCode.KeyM,
		CtrlCmd | Shift | KeyCode.KeyD,
		CtrlCmd | KeyCode.Equal,
		CtrlCmd | KeyCode.Minus,
		CtrlCmd | KeyCode.Digit0,
		KeyCode.F6,
		Shift | KeyCode.F6,
		// Monaco's own palette knows nothing of the app.
		KeyCode.F1,
		CtrlCmd | Shift | KeyCode.KeyP,
		// The editor's shortcuts, see keys.ts.
		CtrlCmd | KeyCode.KeyP,
		CtrlCmd | KeyCode.KeyI,
		CtrlCmd | Shift | KeyCode.KeyO,
		...[
			KeyCode.Digit1,
			KeyCode.Digit2,
			KeyCode.Digit3,
			KeyCode.Digit4,
			KeyCode.Digit5,
			KeyCode.Digit6,
			KeyCode.Digit7,
			KeyCode.Digit8,
			KeyCode.Digit9,
		].map((digit) => CtrlCmd | digit),
	];
	editor.addKeybindingRules(free.map((keybinding) => ({ keybinding, command: null })));
};

type State = languages.IState & { readonly ruleStack: { equals(other: unknown): boolean } };

// The highlighter's own states are never equal, so one key would color every
// line below it again. These are equal when the grammar is in the same place,
// and then Monaco stops at the first line that comes out as it was.
class Place implements languages.IState {
	constructor(readonly state: State) {}
	clone(): Place {
		return this;
	}
	equals(other: languages.IState): boolean {
		return other instanceof Place && this.state.ruleStack.equals(other.state.ruleStack);
	}
}

const LANGUAGES = Object.keys(EDITOR_GRAMMARS) as EditorLanguage[];

// Has the highlighter color Monaco's languages, in the app's two themes. It
// swaps functions on the API it's given, so it gets one of its own.
const colorWith = (
	monaco: Monaco,
	shiki: HighlighterCore,
	shikiToMonaco: (typeof import("@shikijs/monaco"))["shikiToMonaco"]
): void => {
	const { editor, languages } = monaco;
	for (const language of LANGUAGES) languages.register({ id: languageId(language) });
	const facade = {
		editor: { ...editor },
		languages: {
			getLanguages: () => LANGUAGES.map((id) => ({ id })),
			setTokensProvider: (language: EditorLanguage, from: languages.TokensProvider) =>
				languages.setTokensProvider(languageId(language), {
					getInitialState: () => new Place(from.getInitialState() as State),
					tokenize: (line, place) => {
						const { tokens, endState } = from.tokenize(line, (place as Place).state);
						return { tokens, endState: new Place(endState as State) };
					},
				}),
		},
	};
	// It hears that every language is here. A file takes its language only
	// once the grammar is.
	const all = { ...shiki, getLoadedLanguages: () => LANGUAGES };
	shikiToMonaco(all, facade as unknown as Parameters<typeof shikiToMonaco>[1]);
	const show = () => facade.editor.setTheme(themeName(currentTheme()));
	show();
	new MutationObserver(show).observe(document.documentElement, {
		attributeFilter: ["data-theme"],
	});
};

const start = async (): Promise<Core> => {
	const [
		monaco,
		{ default: EditorWorker },
		{ shikiToMonaco },
		{ createHighlighterCore },
		{ createJavaScriptRegexEngine },
		{ default: base },
		{ regexFor },
	] = await Promise.all([
		import("monaco-editor/editor"),
		import("monaco-editor/editor/editor.worker?worker"),
		import("@shikijs/monaco"),
		import("shiki/core"),
		import("shiki/engine/javascript"),
		import("shiki/themes/github-dark-default.mjs"),
		import("@/agent-view/highlight-regex"),
		import("monaco-editor/features/register.all"),
		import("./editor.css"),
	]);
	self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
	const shiki = await createHighlighterCore({
		themes: [themeFrom(base, "dark"), themeFrom(base, "light")],
		langs: [],
		engine: createJavaScriptRegexEngine({ regexConstructor: regexFor }),
	});
	colorWith(monaco, shiki, shikiToMonaco);
	freeKeys(monaco);
	const loaded = new Map<EditorLanguage, Promise<string>>();
	return {
		monaco,
		loadLanguage: (language) => {
			let loading = loaded.get(language);
			if (!loading) {
				loading = Promise.all([EDITOR_GRAMMARS[language](), RULES[language]()]).then(
					async ([grammar, rules]) => {
						await shiki.loadLanguage(...grammar.default);
						const id = languageId(language);
						monaco.languages.setLanguageConfiguration(id, rules);
						return id;
					}
				);
				loaded.set(language, loading);
				// One that didn't load is asked for again with the next file.
				loading.catch(() => loaded.delete(language));
			}
			return loading;
		},
	};
};

let loading: Promise<Core> | null = null;
let held: Core | null = null;

/** Loads Monaco the first time, and gives it at once after that. */
export const loadMonaco = (): Promise<Core> => {
	loading ??= start().then(
		(core) => (held = core),
		(error: unknown) => {
			loading = null;
			throw error;
		}
	);
	return loading;
};

/** Monaco, which an open editor has loaded. */
export const monacoNow = (): Core => {
	if (!held) throw new Error("Monaco isn't loaded yet");
	return held;
};

/** Starts loading Monaco, for a click that's likely to need it. */
export const warmMonaco = (): void => void loadMonaco().catch(() => {});

/** Where a model's text is from. */
export type ModelPlace = {
	readonly device: string;
	/** The checkout's name in this window. */
	readonly checkout: string;
	readonly path: string;
	/** The version it is, when it isn't the file as you edit it. */
	readonly side?: "committed" | "disk";
};

let models = 0;

/** A model for `text`, under a name that says its device, its checkout and its path. */
export const createModel = (text: string, place: ModelPlace): editor.ITextModel => {
	const { monaco } = monacoNow();
	const uri = monaco.Uri.from({
		scheme: "maxhq-file",
		authority: place.device.toLowerCase(),
		path: `/${encodeURIComponent(place.checkout)}/${place.path}`,
		query: place.side ?? "",
	});
	// Two diffs can have the same old side, and a file can be made where a
	// renamed one was.
	const taken = monaco.editor.getModel(uri) !== null;
	const own = taken ? uri.with({ fragment: String((models += 1)) }) : uri;
	const model = monaco.editor.createModel(text, PLAIN, own);
	// The wire has `\n` only, and maxd keeps the file's own endings.
	model.setEOL(monaco.editor.EndOfLineSequence.LF);
	return model;
};
