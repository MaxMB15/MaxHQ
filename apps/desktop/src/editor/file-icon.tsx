// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A file's icon in the Explorer, a tab and a list, by its name: a shape for
// what it is and a color for its language, so a long list of files reads at
// a glance.

import {
	Braces,
	Database,
	File,
	FileArchive,
	FileCode,
	FileCog,
	FileImage,
	FileKey,
	FileLock,
	FileSpreadsheet,
	FileTerminal,
	FileText,
	FileVideo,
	GitBranch,
	Hash,
	type LucideIcon,
	Palette,
	Scale,
} from "lucide-react";
import { memo } from "react";

import { cn } from "@/lib/utils";
import { extensionOf, viewerKind } from "@maxhq/shared/agent-view/viewer-files";
import { nameOf } from "@maxhq/shared/folders/path";

import { type EditorLanguage, editorLanguage } from "./languages";

const TONES = {
	blue: "text-(--series-0)",
	orange: "text-(--series-1)",
	green: "text-(--series-2)",
	yellow: "text-(--series-3)",
	pink: "text-(--series-4)",
	purple: "text-(--series-5)",
	red: "text-(--series-6)",
	teal: "text-(--series-7)",
	gray: "text-muted-foreground",
} as const;

type Look = readonly [LucideIcon, keyof typeof TONES];

const LANGUAGES: Readonly<Partial<Record<EditorLanguage, Look>>> = {
	c: [FileCode, "blue"],
	cpp: [FileCode, "blue"],
	csharp: [FileCode, "purple"],
	css: [Palette, "blue"],
	diff: [FileText, "green"],
	dockerfile: [FileCog, "blue"],
	go: [FileCode, "teal"],
	html: [FileCode, "orange"],
	ini: [FileCog, "gray"],
	java: [FileCode, "red"],
	javascript: [FileCode, "yellow"],
	json: [Braces, "yellow"],
	jsonc: [Braces, "yellow"],
	jsx: [FileCode, "teal"],
	kotlin: [FileCode, "purple"],
	lua: [FileCode, "blue"],
	make: [FileCog, "orange"],
	markdown: [FileText, "blue"],
	nix: [FileCog, "teal"],
	php: [FileCode, "purple"],
	powershell: [FileTerminal, "blue"],
	python: [FileCode, "teal"],
	ruby: [FileCode, "red"],
	rust: [FileCode, "orange"],
	scss: [Palette, "pink"],
	shellscript: [FileTerminal, "green"],
	sql: [Database, "pink"],
	svelte: [FileCode, "orange"],
	swift: [FileCode, "orange"],
	toml: [FileCog, "gray"],
	tsx: [FileCode, "teal"],
	typescript: [FileCode, "blue"],
	vue: [FileCode, "green"],
	xml: [FileCode, "orange"],
	yaml: [FileCog, "purple"],
};

const ENDS: Readonly<Record<string, Look>> = {
	db: [Database, "pink"],
	gz: [FileArchive, "gray"],
	key: [FileKey, "yellow"],
	lock: [FileLock, "gray"],
	pem: [FileKey, "yellow"],
	sqlite: [Database, "pink"],
	svg: [FileImage, "orange"],
	tar: [FileArchive, "gray"],
	zip: [FileArchive, "gray"],
};

const lookOf = (path: string): Look => {
	const name = nameOf(path).toLowerCase();
	const known = ENDS[extensionOf(path)];
	if (known) return known;
	if (name.startsWith(".git")) return [GitBranch, "orange"];
	if (name.startsWith(".env")) return [FileKey, "yellow"];
	if (name.startsWith("license") || name.startsWith("licence")) return [Scale, "yellow"];
	const language = editorLanguage(path);
	const look = language && LANGUAGES[language];
	if (look) return look;
	switch (viewerKind(path)) {
		case "image":
			return [FileImage, "green"];
		case "video":
			return [FileVideo, "purple"];
		case "pdf":
			return [FileText, "red"];
		case "table":
			return [FileSpreadsheet, "green"];
		case "office":
			return [FileText, "blue"];
		case "model":
			return [Hash, "teal"];
		default:
			return language ? [FileCode, "gray"] : [name.startsWith(".") ? FileCog : File, "gray"];
	}
};

/** The icon of the file at `path`. */
export const FileIcon = memo(
	({ path, size = 14, className }: { path: string; size?: number; className?: string }) => {
		const [Icon, tone] = lookOf(path);
		return (
			<Icon
				aria-hidden
				size={size}
				strokeWidth={1.8}
				className={cn("shrink-0", TONES[tone], className)}
			/>
		);
	}
);
FileIcon.displayName = "FileIcon";
