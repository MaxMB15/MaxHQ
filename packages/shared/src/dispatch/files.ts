// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files a request to the dispatcher carries. They stage on the
// dispatcher's device as you add them, and the request waits for each one
// it names. A note goes with a read-only copy, as the dispatcher works in
// no project whose notes it could read, and an agent on another device with
// an excerpt when one can be taken. maxd hands what the dispatcher passes
// on to its agents. A dispatcher too old for files takes none, and no notes.

import {
	type AttachmentId,
	type DeviceId,
	DISPATCHER_FILES_SINCE,
	type UserInput,
} from "../bindings";
import { attachFailure, type FileFailure, takeCopies } from "../composer/copies";
import type { DataSource } from "../data/source";
import { type Draft, fileKeys, toUserInput, withExcerpts } from "../pills/draft";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** How a file in the draft ended up: staged under `id`, or why it isn't. */
export type FileEnd = FileFailure & { readonly key: string; readonly id: AttachmentId | null };

/** The files a client's draft holds, however it keeps them. */
export type DraftFiles = {
	/** Waits until each of these files has staged or failed. */
	readonly settled: (keys: readonly string[]) => Promise<readonly FileEnd[]>;
};

/**
 * Whether the dispatcher on `device` takes files. One whose version isn't
 * known yet is taken as older.
 */
export const takesDispatcherFiles = (view: ViewState, device: DeviceId | null): boolean => {
	const protocol = device === null ? null : (linkForDevice(view, device)?.protocol ?? null);
	return protocol !== null && protocol >= DISPATCHER_FILES_SINCE;
};

/** What a request goes with. */
export type RequestSetup = {
	readonly source: Pick<DataSource, "excerptAgent" | "readNote" | "stagePasted">;
	readonly view: () => ViewState;
	/** The dispatcher's device, where files stage. */
	readonly device: DeviceId;
	readonly files: DraftFiles;
};

/** A request ready to go, or why it can't. */
export type ReadyRequest = { readonly input: UserInput } | { readonly failure: string };

/** Waits for the draft's files and copies, and gives the request that names them. */
export const readyRequest = async (setup: RequestSetup, draft: Draft): Promise<ReadyRequest> => {
	const { source, view, device } = setup;
	const [files, copies] = await Promise.all([
		setup.files.settled(fileKeys(draft.segments)),
		takeCopies(source, view, device, draft.segments, null),
	]);
	const failed = files.filter((file) => file.id === null);
	if (failed.length > 0) return { failure: attachFailure(failed) };
	// An agent you name may only be whom the request is about, so one whose
	// device is away goes without its excerpt.
	if (copies.notesFailure !== null) return { failure: copies.notesFailure };
	const ids = new Map(files.map((file) => [file.key, file.id]));
	const input = toUserInput(draft, (key) => ids.get(key) ?? null);
	return { input: withExcerpts(input, copies.excerpts, copies.notes) };
};
