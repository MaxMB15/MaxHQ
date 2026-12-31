// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The languages the editor knows: which file is in which, its grammar and its
// names. The chat's languages are all here, and the ones below only the
// editor colors. A grammar loads the first time a file in it opens.

import { GRAMMARS } from "@/agent-view/grammars";
import { type Language, languageOf } from "@maxhq/shared/agent-view/highlight";
import { extensionOf } from "@maxhq/shared/agent-view/viewer-files";
import { nameOf } from "@maxhq/shared/folders/path";
import type { LanguageRegistration } from "shiki/core";

type Grammar = () => Promise<{ default: LanguageRegistration[] }>;

// Vite needs each dynamic import spelled out to find it.
const MORE = {
	csharp: () => import("shiki/langs/csharp.mjs"),
	graphql: () => import("shiki/langs/graphql.mjs"),
	hcl: () => import("shiki/langs/hcl.mjs"),
	lua: () => import("shiki/langs/lua.mjs"),
	make: () => import("shiki/langs/make.mjs"),
	markdown: () => import("shiki/langs/markdown.mjs"),
	php: () => import("shiki/langs/php.mjs"),
	powershell: () => import("shiki/langs/powershell.mjs"),
	proto: () => import("shiki/langs/proto.mjs"),
	scss: () => import("shiki/langs/scss.mjs"),
	svelte: () => import("shiki/langs/svelte.mjs"),
	vue: () => import("shiki/langs/vue.mjs"),
} satisfies Record<string, Grammar>;

/** A language the editor colors. */
export type EditorLanguage = Language | keyof typeof MORE;

/** The grammar of each. */
export const EDITOR_GRAMMARS: Readonly<Record<EditorLanguage, Grammar>> = { ...GRAMMARS, ...MORE };

const EXTENSIONS: Readonly<Record<string, EditorLanguage>> = {
	cs: "csharp",
	gql: "graphql",
	graphql: "graphql",
	hcl: "hcl",
	lua: "lua",
	markdown: "markdown",
	md: "markdown",
	mdx: "markdown",
	mk: "make",
	php: "php",
	proto: "proto",
	ps1: "powershell",
	psm1: "powershell",
	scss: "scss",
	svelte: "svelte",
	svg: "xml",
	tf: "hcl",
	vue: "vue",
	webmanifest: "json",
};

// Files known by their name, in lowercase.
const NAMES: Readonly<Record<string, EditorLanguage>> = {
	".bashrc": "shellscript",
	".gitconfig": "ini",
	".zshrc": "shellscript",
	"cargo.lock": "toml",
	containerfile: "dockerfile",
	dockerfile: "dockerfile",
	gemfile: "ruby",
	makefile: "make",
	rakefile: "ruby",
	"tsconfig.json": "jsonc",
};

/** The language of the file at `path`, or null for plain text. */
export const editorLanguage = (path: string): EditorLanguage | null => {
	const extension = extensionOf(path);
	return (
		NAMES[nameOf(path).toLowerCase()] ??
		EXTENSIONS[extension] ??
		languageOf(extension === "" ? null : extension)
	);
};

/** A language as the status line names it. */
export const LANGUAGE_NAMES: Readonly<Record<EditorLanguage, string>> = {
	c: "C",
	cpp: "C++",
	csharp: "C#",
	css: "CSS",
	diff: "Diff",
	dockerfile: "Dockerfile",
	go: "Go",
	graphql: "GraphQL",
	hcl: "HCL",
	html: "HTML",
	ini: "INI",
	java: "Java",
	javascript: "JavaScript",
	json: "JSON",
	jsonc: "JSON with Comments",
	jsx: "JavaScript JSX",
	kotlin: "Kotlin",
	lua: "Lua",
	make: "Makefile",
	markdown: "Markdown",
	nix: "Nix",
	php: "PHP",
	powershell: "PowerShell",
	proto: "Protocol Buffers",
	python: "Python",
	ruby: "Ruby",
	rust: "Rust",
	scss: "SCSS",
	shellscript: "Shell Script",
	sql: "SQL",
	svelte: "Svelte",
	swift: "Swift",
	toml: "TOML",
	tsx: "TypeScript JSX",
	typescript: "TypeScript",
	vue: "Vue",
	xml: "XML",
	yaml: "YAML",
};

// The IDs extensions know a language by, where the grammar's name is another.
const IDS: Readonly<Partial<Record<EditorLanguage, string>>> = {
	jsx: "javascriptreact",
	make: "makefile",
	proto: "proto3",
	tsx: "typescriptreact",
};

/** The ID a language's files have. */
export const languageId = (language: EditorLanguage): string => IDS[language] ?? language;
