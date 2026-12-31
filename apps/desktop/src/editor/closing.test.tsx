// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Leaving over unsaved files on the sample checkout: one dialog for all of
// them, whoever asks, and what each answer does.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { ConfirmHost } from "@/components/confirm";
import { mockSource } from "@/data/mock-source";
import * as native from "@/native/leaving";
import type { FilesAt } from "@maxhq/shared/bindings";
import type { TextBuffer } from "@maxhq/shared/editor/documents";
import { NOW } from "@maxhq/shared/test/build";

import { mayLeave } from "./closing";
import { holdSession } from "./sessions";

// Texts without an editor around them, which `type` changes.
const texts = vi.hoisted(() => new Map<string, (text: string) => void>());
vi.mock("./buffer", () => ({
	makeBuffer: ({ path }: { path: string }, text: string): TextBuffer => {
		const watching = new Set<() => void>();
		let state = 1;
		texts.set(path, (next) => {
			text = next;
			state += 1;
			for (const one of watching) one();
		});
		return {
			text: () => text,
			state: () => state,
			apply: () => {},
			watch: (changed) => {
				watching.add(changed);
				return () => watching.delete(changed);
			},
			dispose: () => watching.clear(),
		};
	},
}));

const FILES = ["src/cache.rs", "README.md"];

const type = (path: string, text: string) => act(() => texts.get(path)!(text));

let said: boolean[] = [];
const stops: (() => void)[] = [];
beforeEach(() => {
	said = [];
	vi.spyOn(native, "saysUnsaved").mockImplementation((unsaved) => void said.push(unsaved));
});
afterEach(() => {
	for (const stop of stops.splice(0)) stop();
	vi.restoreAllMocks();
	texts.clear();
	localStorage.clear();
});

const open = async () => {
	let taken: Services | null = null;
	const Take = () => {
		taken = useServices();
		return null;
	};
	render(
		<ServicesProvider source={mockSource({ now: () => NOW, tick: false })}>
			<Take />
			<ConfirmHost />
		</ServicesProvider>
	);
	const services = taken! as Services;
	await waitFor(() => expect(services.view.getState().view.tables.agent.size).toBeGreaterThan(0));
	const agent = [...services.view.getState().view.tables.agent.values()].find(
		(one) => one.parent === null
	)!.id;
	const at: FilesAt = { kind: "agent", agent };
	const { held, release } = holdSession(services, at);
	// The provider watches for unsaved files, as in the app.
	stops.push(release);
	const { documents } = held.session;
	for (const path of FILES) await act(() => documents.open(path));
	const dirty = () =>
		[...documents.store.getState().open.values()].filter((doc) => doc.dirty).length;
	return { services, documents, dirty };
};

const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

it("leaves at once with nothing unsaved, and says when that changes", async () => {
	const { services, documents } = await open();
	expect(await mayLeave(services)).toBe(true);
	expect(screen.queryByRole("alertdialog")).toBeNull();
	expect(said).toEqual([]);
	type(FILES[0]!, "one");
	type(FILES[1]!, "two");
	expect(said).toEqual([true]);
	for (const path of FILES) await act(() => documents.save(path));
	expect(said).toEqual([true, false]);
});

it("lists every file in one dialog, whoever asks, and saves them all", async () => {
	const { services, dirty } = await open();
	type(FILES[0]!, "one");
	type(FILES[1]!, "two");
	const quits = mayLeave(services);
	const closes = mayLeave(services);
	const dialog = await screen.findByRole("alertdialog");
	for (const path of FILES) expect(within(dialog).getByText(path)).toBeInTheDocument();
	await press("Save all");
	expect(await Promise.all([quits, closes])).toEqual([true, true]);
	expect(dirty()).toBe(0);
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

it("stays on Cancel, with nothing saved", async () => {
	const { services, dirty } = await open();
	type(FILES[0]!, "one");
	const quits = mayLeave(services);
	await press("Cancel");
	expect(await quits).toBe(false);
	expect(dirty()).toBe(1);
});

it("stays when a file couldn't be saved", async () => {
	const { services, documents } = await open();
	type(FILES[0]!, "one");
	vi.spyOn(documents, "save").mockResolvedValue(false);
	const quits = mayLeave(services);
	await press("Save all");
	expect(await quits).toBe(false);
});

it("asks about a file you dropped only once you type in it again", async () => {
	const { services } = await open();
	type(FILES[0]!, "one");
	const quits = mayLeave(services);
	await press("Don't save");
	expect(await quits).toBe(true);
	expect(said).toEqual([true, false]);
	expect(await mayLeave(services)).toBe(true);
	type(FILES[0]!, "one more");
	expect(said).toEqual([true, false, true]);
	const again = mayLeave(services);
	await press("Cancel");
	expect(await again).toBe(false);
});
