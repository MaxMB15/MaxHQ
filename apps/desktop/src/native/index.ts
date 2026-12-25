// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The native pieces the composer needs. In a browser each one answers with
// nothing to give, so the sample data build still runs.

export { NativeFailure } from "./failure";
export {
	checkSpelling,
	correctsSpelling,
	hasNativeSpelling,
	missingDictionaries,
	spellingMenu,
	type MissingDictionary,
	type Misspelling,
	type PageItem,
	type SpellingChoice,
} from "./spelling";
export {
	describePaths,
	moveToTrash,
	pickAttachments,
	readClipboardFiles,
	readClipboardImage,
	revealPath,
	saveExport,
	saveImage,
	thumbnail,
	useThumbnail,
	type FileKind,
	type PathInfo,
	type SavedExport,
} from "./files";
export {
	claimPageDrop,
	DROP_OVER_ATTRIBUTE,
	registerDropTarget,
	useDropTarget,
	type DropHandlers,
	type PageDrag,
} from "./drop";
export { contextMenu, type MenuEntry } from "./menu";
export { model } from "./model";
