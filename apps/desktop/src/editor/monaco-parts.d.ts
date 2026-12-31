// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Monaco ships a language's brackets and comments without types.

declare module "monaco-editor/languages/definitions/*.js" {
	import type { languages } from "monaco-editor/editor";
	export const conf: languages.LanguageConfiguration;
}
