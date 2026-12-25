// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { type AttachmentRef, DISPATCHER_FILES_SINCE } from "../bindings";
import type { ActionResult, DataSource } from "../data/source";
import type { Draft, NoteRef } from "../pills/draft";
import { OBJECT_MARK as MARK } from "../pills/draft";
import { entities, link } from "../test/build";
import { applySnapshot } from "../view/replica";

import { type DraftFiles, readyRequest, takesDispatcherFiles } from "./files";

const MAC = "dev-mac";
const NOTE: NoteRef = { type: "note", project: "p1", note: "n1", title: "Plan", copy: null };

const staged = (id: string, name: string): ActionResult => ({
	status: "ok",
	data: {
		status: "staged",
		attachment: {
			id,
			name,
			kind: "file",
			bytes: 1,
			mime: null,
			path: `/staged/${name}`,
			thumbnail: null,
		} satisfies AttachmentRef,
	},
});

const view = (protocol: number) =>
	applySnapshot({
		seq: 1,
		entities: entities({
			links: [link({ id: "mac", device: MAC, route: { type: "local" }, protocol })],
		}),
	});

/** What a request goes with, its files ending as `ends` says by key. */
const setup = (ends: Record<string, string | null>, source: Partial<DataSource> = {}) => {
	const files: DraftFiles = {
		settled: async (keys) =>
			keys.map((key) => ({
				key,
				name: `${key}.png`,
				id: ends[key] ?? null,
				error: ends[key] ? null : "The disk is full",
			})),
	};
	return {
		source: {
			excerptAgent: vi.fn(async () => {
				throw new Error("devbox is offline");
			}),
			readNote: vi.fn(async () => ({
				status: "ok" as const,
				data: { title: "Plan", body: "Ship it.", deleted: false },
			})),
			stagePasted: vi.fn(async (_device: string, name: string) => staged("copy-1", name)),
			...source,
		} as unknown as DataSource,
		view: () => view(DISPATCHER_FILES_SINCE),
		device: MAC,
		files,
	};
};

const draft = (...segments: Draft["segments"]): Draft => ({ segments, gitItems: [] });

describe("a request's files", () => {
	it("go to a dispatcher new enough for them", () => {
		expect(takesDispatcherFiles(view(DISPATCHER_FILES_SINCE), MAC)).toBe(true);
		expect(takesDispatcherFiles(view(DISPATCHER_FILES_SINCE - 1), MAC)).toBe(false);
		expect(takesDispatcherFiles(view(DISPATCHER_FILES_SINCE), null)).toBe(false);
	});

	it("are named by the copy each one staged as", async () => {
		const ready = await readyRequest(
			setup({ a: "att-a" }),
			draft(
				{ type: "text", text: "Fix " },
				{ type: "pill", pill: { type: "attachment", key: "a" } }
			)
		);
		expect(ready).toEqual({
			input: {
				text: `Fix ${MARK}`,
				attachments: ["att-a"],
				refs: [{ type: "attachment", id: "att-a" }],
			},
		});
	});

	it("keep the request back when one can't be readied, with why", async () => {
		const ready = await readyRequest(
			setup({ a: null }),
			draft({ type: "pill", pill: { type: "attachment", key: "a" } })
		);
		expect(ready).toEqual({
			failure: "Couldn't attach a.png. The disk is full. Remove it, then send again.",
		});
	});

	it("include a copy of each note, as the dispatcher works in no project", async () => {
		const request = setup({});
		const ready = await readyRequest(request, draft({ type: "pill", pill: NOTE }));
		expect(ready).toEqual({
			input: {
				text: MARK,
				attachments: ["copy-1"],
				refs: [{ ...NOTE, copy: "copy-1" }],
			},
		});
		expect(request.source.stagePasted).toHaveBeenCalledWith(
			MAC,
			"Plan.md",
			"text/markdown",
			expect.anything()
		);
	});

	it("leave out the excerpt of an agent whose device is away", async () => {
		const agent = {
			type: "agent" as const,
			agent: "a2",
			title: "Cache fix",
			vendor: "claude" as const,
			device: "dev-devbox",
			excerpt: null,
		};
		const ready = await readyRequest(setup({}), draft({ type: "pill", pill: agent }));
		expect(ready).toEqual({ input: { text: MARK, attachments: [], refs: [agent] } });
	});
});
