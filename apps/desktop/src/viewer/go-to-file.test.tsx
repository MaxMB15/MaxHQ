// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { LAST_EDITOR_KEY } from "@/agent-view/editor-prefs";
import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { panesOf } from "@/layout/panes";
import { NOW } from "@maxhq/shared/test/build";

vi.mock("@/editor/monaco", () => ({
	warmMonaco: () => {},
	loadMonaco: () => new Promise(() => {}),
}));

import { GoToFileHost, readFileQuery } from "./go-to-file";
import { goToFile } from "./go-to-file-store";

beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	// Files open in the viewer while Open in is set to another editor.
	localStorage.setItem(LAST_EDITOR_KEY, "cursor");
});
afterEach(() => {
	localStorage.clear();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

it("reads a line after the name, and only a number", () => {
	expect(readFileQuery(" app.ts:42 ")).toEqual({ name: "app.ts", line: 42 });
	expect(readFileQuery("a:b")).toEqual({ name: "a:b", line: undefined });
});

it("opens the file you pick in the agent's folder, at the line you typed", async () => {
	let services: Services | null = null;
	const Take = () => {
		services = useServices();
		return null;
	};
	const findPaths = vi.fn(async () => [
		{ path: "src", kind: "folder" as const },
		{ path: "src/cache.rs", kind: "file" as const },
		{ path: "tests/cache.rs", kind: "file" as const },
	]);
	const source = { ...mockSource({ now: () => NOW, tick: false }), findPaths };
	render(
		<ServicesProvider source={source}>
			<Take />
			<GoToFileHost />
		</ServicesProvider>
	);
	await act(() => vi.advanceTimersByTimeAsync(50));
	const openFile = vi.spyOn(panesOf(services!), "openFile").mockImplementation(() => {});
	const agent = [...services!.view.getState().view.tables.agent.keys()][0]!;
	act(() => goToFile(services!, agent));
	const field = await screen.findByRole("combobox", { name: "Go to a file" });
	await waitFor(() => expect(field).toHaveFocus());
	fireEvent.change(field, { target: { value: "cache:12" } });
	const found = await screen.findAllByRole("option");
	// A folder has nothing to open.
	expect(found.map((one) => one.title)).toEqual(["src/cache.rs", "tests/cache.rs"]);
	expect(findPaths).toHaveBeenLastCalledWith(agent, "cache");
	fireEvent.keyDown(field, { key: "ArrowDown" });
	fireEvent.keyDown(field, { key: "Enter" });
	expect(openFile).toHaveBeenCalledWith(agent, "tests/cache.rs", { line: 12, split: false });
	expect(screen.queryByRole("combobox", { name: "Go to a file" })).toBeNull();
});

it("says it's searching until the answer for the name you typed is there", async () => {
	let services: Services | null = null;
	const Take = () => {
		services = useServices();
		return null;
	};
	const found = (path: string) => [{ path, kind: "file" as const }];
	let answer: (paths: ReturnType<typeof found>) => void = () => {};
	const findPaths = vi
		.fn(() => new Promise<ReturnType<typeof found>>((done) => (answer = done)))
		.mockResolvedValueOnce(found("src/cache.rs"));
	const source = { ...mockSource({ now: () => NOW, tick: false }), findPaths };
	render(
		<ServicesProvider source={source}>
			<Take />
			<GoToFileHost />
		</ServicesProvider>
	);
	await act(() => vi.advanceTimersByTimeAsync(50));
	const agent = [...services!.view.getState().view.tables.agent.keys()][0]!;
	act(() => goToFile(services!, agent));
	const field = await screen.findByRole("combobox", { name: "Go to a file" });
	fireEvent.change(field, { target: { value: "cache" } });
	await screen.findByRole("option");
	fireEvent.change(field, { target: { value: "window" } });
	expect(screen.getByRole("status")).toHaveTextContent("Searching…");
	await act(() => vi.advanceTimersByTimeAsync(1_000));
	expect(findPaths).toHaveBeenLastCalledWith(agent, "window");
	expect(screen.getByRole("status")).toHaveTextContent("Searching…");
	await act(async () => answer([]));
	expect(screen.getByRole("status")).toHaveTextContent("No files match");
});

it("looks through the whole checkout for the editor, and opens the file there", async () => {
	localStorage.setItem(LAST_EDITOR_KEY, "maxhq");
	let services: Services | null = null;
	const Take = () => {
		services = useServices();
		return null;
	};
	render(
		<ServicesProvider source={mockSource({ now: () => NOW, tick: false })}>
			<Take />
			<GoToFileHost />
		</ServicesProvider>
	);
	await act(() => vi.advanceTimersByTimeAsync(50));
	const openEditor = vi
		.spyOn(panesOf(services!), "openEditor")
		.mockImplementation(() => undefined);
	const agent = [...services!.view.getState().view.tables.agent.values()].find(
		(one) => one.parent === null
	)!.id;
	act(() => goToFile(services!, agent));
	const field = await screen.findByRole("combobox", { name: "Go to a file" });
	fireEvent.change(field, { target: { value: "meter.rs:3" } });
	await waitFor(() =>
		expect(screen.getAllByRole("option").map((one) => one.title)).toEqual([
			"src/usage/meter.rs",
		])
	);
	fireEvent.keyDown(field, { key: "Enter" });
	expect(openEditor).toHaveBeenCalledWith(
		{ at: { kind: "agent", agent }, path: "src/usage/meter.rs", look: undefined },
		{ split: false }
	);
});
