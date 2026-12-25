// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How files get into a text box as pills: from the picker, a drop from the
// Finder or the page, a paste, or a visual's card. Pasted text over a size
// goes in as a text file, and a pasted piece of a draft with the files it
// carries. Each box says where its files stage, and hears why some didn't
// make it. The composer and the dispatcher's field share it.

import { pictureExtension, pictureMime } from "@maxhq/shared/composer/images";
import { readFragment } from "@maxhq/shared/pills/clipboard";
import type { Segment } from "@maxhq/shared/pills/draft";
import { readVisual, visualFragment } from "@maxhq/shared/pills/visual";
import type { VisualTransfer } from "@maxhq/shared/visuals/transfer";
import type { RefObject } from "react";

import type { DraggedFile } from "@/agent-view/file-drag";

import type { PromptEditorHandle } from "./editor";
import { intakeFailure } from "./failure";
import { filePills, type Placing, placeFragment } from "./fragment";
import type { PaneFile } from "./pane-files";
import { nextPastedTextFileName, pastesAsFile } from "./paste";

/** Puts pills in the box, at the caret or where a drop goes. */
export type Put = (segments: Segment[]) => void;

/**
 * The first free name among `pasted-image.png`, `pasted-image-2.png` and
 * on, with `extension` in place of png.
 */
const nextPastedImageName = (existing: readonly string[], extension: string): string => {
	const names = new Set(existing.map((name) => name.toLowerCase()));
	const first = `pasted-image.${extension}`;
	if (!names.has(first)) return first;
	for (let sequence = 2; ; sequence += 1) {
		const candidate = `pasted-image-${sequence}.${extension}`;
		if (!names.has(candidate)) return candidate;
	}
};

export type IntakeSetup = Placing & {
	readonly editor: RefObject<PromptEditorHandle | null>;
	/** Hears what the error line says when files didn't make it in. */
	readonly onError: (text: string) => void;
	/** Takes a paste that's one link and nothing else. Returns whether it did. */
	readonly onLink: (text: string) => boolean;
};

/** The ways files get into a box. */
export type Intake = {
	/** Adds files dropped from the Finder, by path. */
	readonly dropPaths: (paths: readonly string[], put?: Put) => void;
	/** Adds a file dragged out of a timeline. */
	readonly dropTimelineFile: (file: DraggedFile, put?: Put) => void;
	/** Adds files the webview dropped itself, where a drop goes. */
	readonly dropFiles: (files: readonly File[]) => void;
	/** Adds a visual dropped on the box. */
	readonly dropVisual: (visual: VisualTransfer) => void;
	/** A visual as its pill, its page staging as a file. */
	readonly placeVisual: (visual: VisualTransfer) => Segment[];
	/** Opens the picker and adds what you pick. */
	readonly pick: () => Promise<void>;
	/** Takes a paste. Returns whether it did, so the text box doesn't. */
	readonly paste: (data: DataTransfer) => boolean;
	/** Takes files another field in the pane handed on, without the focus. */
	readonly handIn: (file: PaneFile) => void;
};

/** The ways files get into the box `setup` describes. */
export const useIntake = (setup: IntakeSetup): Intake => {
	const { editor, attachments, context, onError, onLink } = setup;
	const { native } = context;
	const toCaret: Put = (segments) => editor.current?.insertSegments(segments);
	const toDrop: Put = (segments) => editor.current?.dropSegments(segments);
	const names = () => attachments.getState().chips.map((chip) => chip.name);
	const placeVisual = (visual: VisualTransfer): Segment[] =>
		placeFragment(visualFragment(visual), setup);

	const dropPaths = (paths: readonly string[], put = toDrop) =>
		put(filePills(attachments.getState().addPaths(context, paths)));

	const dropTimelineFile = (file: DraggedFile, put = toDrop) =>
		put(filePills([attachments.getState().addFromAgent(context, file)]));

	/**
	 * Adds pasted or dropped files as pills. Every file reads first, so each
	 * pill goes in as soon as its file is added.
	 */
	const addFiles = async (files: readonly File[], put = toCaret) => {
		const read = await Promise.all(
			files.map(async (file) => ({ file, bytes: new Uint8Array(await file.arrayBuffer()) }))
		);
		const store = attachments.getState();
		const keys = read.map(({ file, bytes }) =>
			store.addBytes(
				context,
				file.name || "pasted-file",
				file.type || "application/octet-stream",
				bytes
			)
		);
		put(filePills(keys));
	};

	const pasteFiles = async (files: readonly File[], text: string, put = toCaret) => {
		try {
			// Photos copied on a phone arrive as files only the system may
			// read, so the native side hands over copies it made from the
			// bytes the clipboard holds, and maxd can read every path here.
			const paths = await native.readClipboardFiles();
			if (paths.length > 0) {
				put(filePills(attachments.getState().addPaths(context, paths)));
				return;
			}
			const picture = await native.readClipboardImage();
			if (picture) {
				const mime = pictureMime(picture) ?? "image/png";
				const name = nextPastedImageName(names(), pictureExtension(mime));
				put(filePills([attachments.getState().addBytes(context, name, mime, picture)]));
				return;
			}
		} catch (failure) {
			onError(intakeFailure(failure, "paste"));
		}
		if (files.length > 0) await addFiles(files, put);
		else if (!onLink(text) && text !== "") editor.current?.insert(text);
	};

	return {
		dropPaths,
		dropTimelineFile,
		dropFiles: (files) => void addFiles(files, toDrop),
		dropVisual: (visual) => toDrop(placeVisual(visual)),
		placeVisual,
		pick: async () => {
			try {
				const paths = await native.pickAttachments();
				const keys = attachments.getState().addPaths(context, paths);
				editor.current?.insertSegments(filePills(keys));
			} catch (failure) {
				onError(intakeFailure(failure, "pick"));
			}
			editor.current?.focus();
		},
		paste: (data) => {
			const fragment = readFragment(data);
			if (fragment) {
				toCaret(placeFragment(fragment, setup));
				return true;
			}
			// A visual's own type, or text that is one visual's block and nothing else.
			const visual = readVisual(data);
			if (visual) {
				toCaret(placeVisual(visual));
				return true;
			}
			const text = data.getData("text/plain");
			const files = Array.from(data.files);
			const types = Array.from(data.types);
			if (files.length > 0 || types.includes("Files") || types.includes("text/uri-list")) {
				void pasteFiles(files, text);
				return true;
			}
			if (text !== "" && pastesAsFile(text)) {
				const name = nextPastedTextFileName(names());
				const key = attachments
					.getState()
					.addBytes(context, name, "text/plain", new TextEncoder().encode(text));
				toCaret(filePills([key]));
				return true;
			}
			return onLink(text);
		},
		handIn: (file) => {
			const put: Put = (segments) => editor.current?.dropSegments(segments, false);
			switch (file.type) {
				case "paths":
					return dropPaths(file.paths, put);
				case "timeline":
					return dropTimelineFile(file.file, put);
				case "dropped":
					return void addFiles(file.files, put);
				case "pasted":
					return void pasteFiles(file.files, "", put);
			}
		},
	};
};
