// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Leaving over unsaved files on the sample checkout: one dialog for all of
// them, whoever asks, and what each answer does.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type DockviewApi, DockviewReact } from "dockview-react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { confirmAndDelete } from "@/app/delete-agents";
import { ConfirmHost } from "@/components/confirm";
import { mockSource } from "@/data/mock-source";
import { editorPanes, editorParams } from "@/layout/editor-tabs";
import { AGENT_PANE, EDITOR_PANE, panesOf } from "@/layout/panes";
import * as native from "@/native/leaving";
import type { FilesAt } from "@maxhq/shared/bindings";
import type { TextBuffer } from "@maxhq/shared/editor/documents";
import { NOW } from "@maxhq/shared/test/build";

import { closeDeleted, mayDelete, mayLeave } from "./closing";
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
		(one) => one.parent === null && one.control === "held"
	)!.id;
	const at: FilesAt = { kind: "agent", agent };
	const { held, release } = holdSession(services, at);
	// The provider watches for unsaved files, as in the app.
	stops.push(release);
	const { documents } = held.session;
	for (const path of FILES) await act(() => documents.open(path));
	const dirty = () =>
		[...documents.store.getState().open.values()].filter((doc) => doc.dirty).length;
	return { services, documents, dirty, at };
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

/** The window's panes, with the two files in tabs of theirs. */
const inTabs = (services: Services, at: FilesAt) => {
	let api: DockviewApi | undefined;
	const nothing = { [AGENT_PANE]: () => null, [EDITOR_PANE]: () => null };
	render(
		<DockviewReact
			components={nothing}
			tabComponents={nothing}
			onReady={(event) => {
				api = event.api;
			}}
		/>
	);
	const panes = panesOf(services);
	stops.push(panes.attach(api!));
	act(() => {
		for (const path of FILES) panes.openEditor({ at, path }, {});
	});
	return () => editorPanes(api!).map((pane) => editorParams(pane)!.path);
};

it("asks about unsaved files before their agent is deleted, and then closes its tabs", async () => {
	const { services, dirty, at } = await open();
	const tabs = inTabs(services, at);
	expect(tabs()).toEqual(FILES);
	type(FILES[0]!, "one");
	const id = at.kind === "agent" ? at.agent : "";
	const agent = () => services.view.getState().view.tables.agent.get(id);

	const stays = confirmAndDelete(services, [agent()!]);
	await press("Delete");
	const dialog = await screen.findByText("Save the changes to 1 file?");
	expect(dialog).toBeInTheDocument();
	await press("Cancel");
	expect(await stays).toEqual([]);
	expect(agent()).toBeDefined();
	expect(dirty()).toBe(1);
	expect(tabs()).toEqual(FILES);

	const goes = confirmAndDelete(services, [agent()!]);
	await press("Delete");
	await press("Save all");
	await act(async () => expect(await goes).toEqual([]));
	expect(dirty()).toBe(0);
	expect(agent()).toBeUndefined();
	expect(tabs()).toEqual([]);
});

it("asks only about the files of the agents that go", async () => {
	const { services } = await open();
	type(FILES[0]!, "one");
	expect(await mayDelete(services, new Set(["someone-else"]))).toBe(true);
	expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("keeps a tab with text you'd lose when its agent went another way", async () => {
	const { services, at } = await open();
	const tabs = inTabs(services, at);
	type(FILES[0]!, "one");
	act(() => closeDeleted(services, new Set([at.kind === "agent" ? at.agent : ""])));
	expect(tabs()).toEqual([FILES[0]]);
});

it("asks again about a file you said to drop when its agent isn't deleted after all", async () => {
	const { services, at } = await open();
	type(FILES[0]!, "one");
	const id = at.kind === "agent" ? at.agent : "";
	const agent = services.view.getState().view.tables.agent.get(id)!;
	vi.spyOn(services.source, "deleteAgent").mockRejectedValue(new Error("No route."));
	const deleting = confirmAndDelete(services, [agent]);
	await press("Delete");
	await press("Don't save");
	await act(async () => expect(await deleting).toHaveLength(1));
	expect(said).toEqual([true, false, true]);
	const quits = mayLeave(services);
	await press("Cancel");
	expect(await quits).toBe(false);
});
