// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The editor's two themes, made from the app's own tokens. Monaco takes only
// hex colors, so a canvas reads each token, whatever way it's written.
// monaco.ts hands them over.

import type { ThemeRegistration } from "shiki/core";

import { themeTokens } from "@/app/theme-tokens";
import { codeColors } from "@maxhq/shared/agent-view/highlight";
import type { Theme } from "@maxhq/shared/theme/theme";

/** What Monaco calls the app's `theme`. */
export const themeName = (theme: Theme): string => `maxhq-${theme}`;

const VARIABLE = /^var\((--[\w-]+)(?:,\s*(.*))?\)$/;

// A token's own value, past the tokens it's made of.
const valueOf = (tokens: Readonly<Record<string, string>>, name: string): string => {
	const value = tokens[name] ?? "";
	const other = VARIABLE.exec(value);
	if (!other) return value;
	const [, next = "", fallback = ""] = other;
	if (next in tokens) return valueOf(tokens, next);
	const last = VARIABLE.exec(fallback)?.[1];
	return last === undefined ? fallback : valueOf(tokens, last);
};

/** Reads CSS colors as hex, `strength` of them from 0 to 1. */
const hexReader = () => {
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 1;
	const pen = canvas.getContext("2d", { willReadFrequently: true });
	return (color: string, strength: number): string => {
		if (!pen || color === "") return "";
		pen.clearRect(0, 0, 1, 1);
		pen.fillStyle = color;
		pen.fillRect(0, 0, 1, 1);
		const [r = 0, g = 0, b = 0, a = 0] = pen.getImageData(0, 0, 1, 1).data;
		return `#${[r, g, b, Math.round(a * strength)].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
	};
};

// Each of the editor's surfaces: the token it takes, and how much of it.
const SURFACES: Readonly<Record<string, string | readonly [string, number]>> = {
	"editor.background": "--background",
	"editor.foreground": "--code-text",
	"editorCursor.foreground": "--foreground",
	"editor.selectionBackground": ["--primary", 0.32],
	"editor.inactiveSelectionBackground": ["--primary", 0.18],
	"editor.selectionHighlightBackground": ["--primary", 0.16],
	"editor.wordHighlightBackground": ["--primary", 0.14],
	"editor.wordHighlightStrongBackground": ["--primary", 0.2],
	"editor.wordHighlightTextBackground": ["--primary", 0.14],
	"editor.lineHighlightBackground": ["--accent", 0.6],
	"editor.lineHighlightBorder": ["--accent", 0],
	"editor.rangeHighlightBackground": ["--primary", 0.16],
	"editor.findMatchBackground": ["--find-active-bg", 0.65],
	"editor.findMatchHighlightBackground": ["--find-active-bg", 0.25],
	"editorLineNumber.foreground": ["--muted-foreground", 0.7],
	"editorLineNumber.activeForeground": "--foreground",
	"editorIndentGuide.background1": ["--track", 0.9],
	"editorIndentGuide.activeBackground1": "--muted-foreground",
	"editorWhitespace.foreground": ["--muted-foreground", 0.45],
	"editorRuler.foreground": "--border",
	"editorBracketMatch.background": ["--primary", 0.14],
	"editorBracketMatch.border": ["--primary", 0.55],
	"editorBracketHighlight.foreground1": "--code-variable",
	"editorBracketHighlight.foreground2": "--code-function",
	"editorBracketHighlight.foreground3": "--code-constant",
	"editorBracketHighlight.unexpectedBracket.foreground": "--destructive",
	"editorOverviewRuler.border": ["--border", 0],
	"editorOverviewRuler.findMatchForeground": "--find-active-bg",
	"editorOverviewRuler.selectionHighlightForeground": ["--primary", 0.6],
	"editorOverviewRuler.wordHighlightForeground": ["--primary", 0.5],
	"editorOverviewRuler.wordHighlightTextForeground": ["--primary", 0.5],
	"editorStickyScroll.background": "--background",
	"editorStickyScroll.shadow": "--border",
	"editorStickyScrollHover.background": "--accent",
	"editorWidget.background": "--popover",
	"editorWidget.foreground": "--popover-foreground",
	"editorWidget.border": "--input",
	"editorWidget.resizeBorder": "--ring",
	"editorHoverWidget.background": "--popover",
	"editorHoverWidget.border": "--input",
	"editorLink.activeForeground": "--primary",
	"editorUnicodeHighlight.border": "--status-busy",
	"editor.foldBackground": ["--primary", 0.08],
	"editorGutter.foldingControlForeground": "--muted-foreground",
	"editorGroup.border": "--border",
	"diffEditor.insertedTextBackground": ["--diff-added", 0.18],
	"diffEditor.removedTextBackground": ["--diff-removed", 0.18],
	"diffEditor.insertedLineBackground": ["--diff-added", 0.09],
	"diffEditor.removedLineBackground": ["--diff-removed", 0.09],
	"diffEditor.border": "--border",
	"diffEditor.diagonalFill": ["--muted-foreground", 0.18],
	"diffEditor.unchangedRegionBackground": "--card",
	"diffEditor.unchangedRegionForeground": "--muted-foreground",
	"diffEditorOverview.insertedForeground": ["--diff-added", 0.6],
	"diffEditorOverview.removedForeground": ["--diff-removed", 0.6],
	"minimap.background": "--background",
	"minimap.selectionHighlight": ["--primary", 0.7],
	"minimap.findMatchHighlight": "--find-active-bg",
	"minimapSlider.background": ["--scrollbar-thumb", 0.35],
	"minimapSlider.hoverBackground": ["--scrollbar-thumb", 0.55],
	"minimapSlider.activeBackground": ["--scrollbar-thumb", 0.7],
	"scrollbar.shadow": ["--border", 0.9],
	"scrollbarSlider.background": ["--scrollbar-thumb", 0.6],
	"scrollbarSlider.hoverBackground": "--scrollbar-thumb-hover",
	"scrollbarSlider.activeBackground": "--scrollbar-thumb-hover",
	focusBorder: "--ring",
	foreground: "--foreground",
	descriptionForeground: "--muted-foreground",
	"icon.foreground": "--secondary-foreground",
	"widget.shadow": ["--canvas", 0.55],
	"widget.border": "--input",
	"input.background": "--secondary",
	"input.foreground": "--foreground",
	"input.border": "--input",
	"input.placeholderForeground": "--muted-foreground",
	"inputOption.activeBackground": ["--primary", 0.25],
	"inputOption.activeForeground": "--foreground",
	"inputOption.activeBorder": "--primary",
	"inputOption.hoverBackground": "--accent",
	"toolbar.hoverBackground": "--accent",
	"button.background": "--primary",
	"button.foreground": "--primary-foreground",
	"button.hoverBackground": ["--primary", 0.85],
	"quickInput.background": "--popover",
	"quickInput.foreground": "--popover-foreground",
	"quickInputList.focusBackground": "--selected",
	"quickInputList.focusForeground": "--foreground",
	"list.hoverBackground": "--accent",
	"list.focusBackground": "--selected",
	"list.focusForeground": "--foreground",
	"list.highlightForeground": "--primary",
	"pickerGroup.border": "--border",
	"pickerGroup.foreground": "--muted-foreground",
	"keybindingLabel.background": "--secondary",
	"keybindingLabel.foreground": "--secondary-foreground",
	"keybindingLabel.border": "--input",
	"keybindingLabel.bottomBorder": "--input",
};

/** `base`, the theme code is highlighted with, in the colors of the app's `theme`. */
export const themeFrom = (base: ThemeRegistration, theme: Theme): ThemeRegistration => {
	const tokens = themeTokens(theme);
	const hex = hexReader();
	const token = (name: string, strength = 1) => hex(valueOf(tokens, name), strength);
	// Its rules take six digits, and its surfaces take eight.
	const code = codeColors((name) => token(`--code-${name}`).slice(0, 7));
	const recolored = (color: string | undefined) =>
		color === undefined ? color : code[color.toLowerCase()] || color;
	const surfaces = Object.entries(SURFACES).flatMap(([surface, from]) => {
		const color = typeof from === "string" ? token(from) : token(...from);
		return color === "" ? [] : [[surface, color] as const];
	});
	return {
		name: themeName(theme),
		type: theme,
		fg: recolored(base.fg),
		bg: token("--background").slice(0, 7) || base.bg,
		colors: Object.fromEntries(surfaces),
		settings: (base.settings ?? base.tokenColors ?? []).map((rule) => ({
			...rule,
			settings: {
				...rule.settings,
				foreground: recolored(rule.settings.foreground),
				// A rule's own ground would draw over the editor's.
				background: undefined,
			},
		})),
	};
};
