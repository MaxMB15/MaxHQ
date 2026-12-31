// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Shiki in a worker, so building the highlighter, compiling a grammar and
// tokenizing a long block never cost the page a frame. It uses Shiki's
// JavaScript regex engine, since the app's content policy doesn't allow
// WebAssembly. Each grammar loads the first time a block in its language
// asks for it.

import { CODE_THEME, codeColors } from "@maxhq/shared/agent-view/highlight";
import type { HighlighterCore } from "shiki/core";

import { GRAMMARS } from "./grammars";
import type { HighlightJob, HighlightReply, Language, Lines } from "./highlight";
import { regexFor } from "./highlight-regex";

// The theme's colors as the app's `--code-*` tokens, so highlighted code
// takes the app's theme.
export const CODE_COLORS = codeColors((name) => `var(--code-${name})`);

// Shiki stops a line after 500 ms by default and leaves the rest of it plain.
// A grammar's regexes compile the first time they run, and in WebKit that
// alone can take a cold first line past 500 ms. The limit is only checked
// between matches, and the worker never holds up the page, so this one only
// cuts lines that are truly slow.
const LINE_TIME_LIMIT = 5_000;

let core: Promise<HighlighterCore> | null = null;

const highlighter = (): Promise<HighlighterCore> => {
	core ??= (async () => {
		const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, theme] =
			await Promise.all([
				import("shiki/core"),
				import("shiki/engine/javascript"),
				import("shiki/themes/github-dark-default.mjs"),
			]);
		return createHighlighterCore({
			themes: [theme.default],
			langs: [],
			engine: createJavaScriptRegexEngine({ regexConstructor: regexFor }),
		});
	})();
	return core;
};

const loaded = new Map<Language, Promise<void>>();

const loadGrammar = (shiki: HighlighterCore, lang: Language): Promise<void> => {
	let loading = loaded.get(lang);
	if (!loading) {
		loading = GRAMMARS[lang]().then((grammar) => shiki.loadLanguage(...grammar.default));
		loaded.set(lang, loading);
	}
	return loading;
};

/** Highlights code, or gives null when Shiki can't. */
export const tokenize = async ({ code, lang }: HighlightJob): Promise<Lines | null> => {
	if (!(lang in GRAMMARS)) return null;
	try {
		const shiki = await highlighter();
		await loadGrammar(shiki, lang);
		return shiki
			.codeToTokensBase(code, {
				lang,
				theme: CODE_THEME,
				colorReplacements: CODE_COLORS,
				tokenizeTimeLimit: LINE_TIME_LIMIT,
			})
			.map((line) =>
				line.map((t) => ({ content: t.content, color: t.color, fontStyle: t.fontStyle }))
			);
	} catch (error) {
		console.warn("Couldn't highlight code", error);
		return null;
	}
};

self.addEventListener("message", (event: MessageEvent<HighlightJob>) => {
	void tokenize(event.data).then((lines) => {
		const reply: HighlightReply = { id: event.data.id, lines };
		self.postMessage(reply);
	});
});
