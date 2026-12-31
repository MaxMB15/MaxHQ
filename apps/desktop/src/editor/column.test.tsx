// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The column on the sample files: what the keys do in the Explorer, a file
// made, renamed, deleted and brought back, and Search and Source control.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { panesOf } from "@/layout/panes";
import { NOW } from "@maxhq/shared/test/build";

import { EditorColumn } from "./column";
import { showColumn } from "./column-store";
import { sessionAt } from "./sessions";

// Monaco draws nothing without a browser, and the column only starts it.
vi.mock("./monaco", () => ({
	loadMonaco: () => new Promise(() => {}),
	warmMonaco: () => {},
	monacoNow: () => {
		throw new Error("not here");
	},
}));

beforeEach(() => {
	// jsdom lays nothing out, so the lists get a height to fill.
	vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
	vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(260);
	vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
	);
});
afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
});

const open = async () => {
	let services: Services | null = null;
	const Take = () => {
		services = useServices();
		return null;
	};
	render(
		<ServicesProvider source={mockSource({ now: () => NOW, tick: false })}>
			<Take />
			<EditorColumn>
				<p>Sub-agents</p>
			</EditorColumn>
		</ServicesProvider>
	);
	await waitFor(() =>
		expect(services!.view.getState().view.tables.agent.size).toBeGreaterThan(0)
	);
	const agent = [...services!.view.getState().view.tables.agent.values()].find(
		(one) => one.parent === null
	)!.id;
	const at = { kind: "agent", agent } as const;
	const openEditor = vi
		.spyOn(panesOf(services!), "openEditor")
		.mockImplementation(() => undefined);
	expect(screen.getByText("Sub-agents")).toBeInTheDocument();
	act(() => showColumn(services!, "explorer", at));
	await screen.findByRole("treeitem", { name: /src/ });
	return { services: services!, at, openEditor, tree: screen.getByRole("tree") };
};

const rows = () =>
	screen.getAllByRole("treeitem").map((row) => row.getAttribute("title")!.split("\n")[0]);

it("takes the sub-agents' place, with your keys in the files", async () => {
	const { tree } = await open();
	expect(screen.queryByText("Sub-agents")).toBeNull();
	expect(tree).toHaveFocus();
	fireEvent.click(screen.getByRole("button", { name: /Close the files/ }));
	expect(screen.getByText("Sub-agents")).toBeInTheDocument();
});

it("opens folders and looks at files with the keys alone", async () => {
	const { tree, openEditor, at } = await open();
	for (const key of "src") fireEvent.keyDown(tree, { key });
	fireEvent.keyDown(tree, { key: "ArrowRight" });
	await waitFor(() => expect(rows()).toContain("src/cache.rs"));
	fireEvent.keyDown(tree, { key: "ArrowRight" });
	fireEvent.keyDown(tree, { key: "ArrowDown" });
	fireEvent.keyDown(tree, { key: " " });
	expect(openEditor).toHaveBeenLastCalledWith(
		{ at, path: "src/cache.rs", look: undefined },
		{ preview: true }
	);
	fireEvent.keyDown(tree, { key: "ArrowDown", metaKey: true });
	expect(openEditor).toHaveBeenLastCalledWith(
		{ at, path: "src/cache.rs", look: undefined },
		{ preview: false }
	);
	// Left goes to the folder, and then closes it.
	fireEvent.keyDown(tree, { key: "ArrowLeft" });
	fireEvent.keyDown(tree, { key: "ArrowLeft" });
	await waitFor(() => expect(rows()).not.toContain("src/cache.rs"));
});

it("makes a file with its folders, renames it, deletes it and brings it back", async () => {
	const { tree, openEditor, at } = await open();
	fireEvent.click(screen.getByRole("button", { name: "New file" }));
	const field = await screen.findByRole("textbox", { name: "The new file's name" });
	fireEvent.change(field, { target: { value: "README.md" } });
	expect(screen.getByRole("alert")).toHaveTextContent("README.md is there already.");
	fireEvent.change(field, { target: { value: "lib/new.ts" } });
	fireEvent.keyDown(field, { key: "Enter" });
	await waitFor(() => expect(rows()).toContain("lib/new.ts"));
	expect(openEditor).toHaveBeenLastCalledWith({ at, path: "lib/new.ts", look: undefined }, {});

	fireEvent.click(screen.getByRole("treeitem", { name: /new\.ts/ }));
	fireEvent.keyDown(tree, { key: "Enter" });
	const name = await screen.findByRole("textbox", { name: "Rename new.ts" });
	fireEvent.change(name, { target: { value: "old.ts" } });
	fireEvent.keyDown(name, { key: "Enter" });
	await waitFor(() => expect(rows()).toContain("lib/old.ts"));

	fireEvent.click(screen.getByRole("treeitem", { name: /old\.ts/ }));
	fireEvent.keyDown(tree, { key: "Backspace", metaKey: true });
	await screen.findByText("Deleted old.ts");
	await waitFor(() => expect(rows()).not.toContain("lib/old.ts"));
	fireEvent.click(screen.getByRole("button", { name: "Undo" }));
	await waitFor(() => expect(rows()).toContain("lib/old.ts"));
});

it("finds text, and goes to where it is", async () => {
	const { services, at, openEditor } = await open();
	act(() => showColumn(services, "search", at));
	const field = await screen.findByRole("textbox", { name: "Search in files" });
	expect(field).toHaveFocus();
	fireEvent.change(field, { target: { value: "elapsed" } });
	const found = await screen.findByRole("listbox", { name: "What it found" });
	const [, line] = within(found).getAllByRole("option");
	expect(line).toHaveTextContent("elapsed");
	fireEvent.click(line!);
	expect(openEditor).toHaveBeenLastCalledWith(
		{ at, path: "src/cache.rs", look: undefined },
		{ preview: true }
	);
	expect(screen.getByText(/look like they hold secrets|looks like it holds/)).toBeInTheDocument();
});

it("lists what changed, each a click from its diff", async () => {
	const { services, at, openEditor } = await open();
	act(() => showColumn(services, "changes", at));
	const list = await screen.findByRole("listbox", { name: "Changed files" });
	fireEvent.click(await within(list).findByTitle(/^src\/cache\.rs/));
	expect(openEditor).toHaveBeenLastCalledWith(
		{ at, path: "src/cache.rs", look: "diff" },
		{ preview: true }
	);
});

it("lets the checkout go once nothing shows it", async () => {
	const { services, at } = await open();
	expect(sessionAt(services, at)).not.toBeNull();
	fireEvent.click(screen.getByRole("button", { name: /Close the files/ }));
	await waitFor(() => expect(sessionAt(services, at)).toBeNull());
});
