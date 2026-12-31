// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, render } from "@testing-library/react";
import { type DockviewApi, DockviewReact } from "dockview-react";
import { describe, expect, it, vi } from "vitest";

import { closePanel, guardClose } from "./close-guard";
import { editorParams, keepTab, moveTabs, recentFiles, watchEditorGroup } from "./editor-tabs";
import { paneId, type PaneParams, paneParams } from "./pane-id";
import { AGENT_PANE, createPanes, EDITOR_PANE } from "./panes";

const at = { kind: "agent", agent: "a1" } as const;

const dock = () => {
	let api: DockviewApi | undefined;
	const nothing = { [AGENT_PANE]: () => null, [EDITOR_PANE]: () => null };
	render(
		<DockviewReact
			components={nothing}
			tabComponents={nothing}
			dndStrategy="pointer"
			onReady={(event) => {
				api = event.api;
			}}
		/>
	);
	const panes = createPanes((params: PaneParams) => ("path" in params ? params.path : "agent"));
	panes.attach(api!);
	act(() => panes.open("a1"));
	const stop = watchEditorGroup(api!);
	const open = (path: string, options = {}) => act(() => panes.openEditor({ at, path }, options));
	const tabs = () =>
		api!.panels.flatMap((pane) => {
			const params = editorParams(pane);
			return params ? [params.path + (params.preview ? "?" : "")] : [];
		});
	return { api: api!, panes, open, tabs, stop };
};

describe("a file's tab", () => {
	it("has an ID that says its checkout, path, copy and look", () => {
		const params: PaneParams = { kind: "editor", at, path: "a b/c.ts", copy: 2, look: "diff" };
		expect(paneParams(paneId(params))).toEqual(params);
		const box: PaneParams = {
			...params,
			at: { kind: "workspace", workspace: "w/1" },
			look: "text",
		};
		expect(paneParams(paneId(box))).toEqual(box);
	});

	it("opens beside the agent, and the next one in the same group", () => {
		const { api, open } = dock();
		open("a.ts");
		expect(api.groups).toHaveLength(2);
		act(() => api.getPanel("a1")!.api.setActive());
		open("b.ts");
		expect(api.groups).toHaveLength(2);
		expect(api.activePanel!.group.panels).toHaveLength(2);
	});

	it("gives way to the next one while you only look", () => {
		const { open, tabs } = dock();
		open("a.ts", { preview: true });
		open("b.ts", { preview: true });
		expect(tabs()).toEqual(["b.ts?"]);
		open("b.ts");
		open("c.ts", { preview: true });
		expect(tabs()).toEqual(["b.ts", "c.ts?"]);
	});

	it("stays once you keep it", () => {
		const { api, open, tabs } = dock();
		open("a.ts", { preview: true });
		act(() => keepTab(api.activePanel));
		open("b.ts", { preview: true });
		expect(tabs()).toEqual(["a.ts", "b.ts?"]);
	});

	it("shows again where it's open, and twice only when you split it", () => {
		const { api, open, tabs } = dock();
		open("a.ts");
		open("b.ts");
		open("a.ts");
		expect(tabs()).toEqual(["a.ts", "b.ts"]);
		expect(editorParams(api.activePanel)?.path).toBe("a.ts");
		open("a.ts", { split: true });
		expect(tabs()).toEqual(["a.ts", "b.ts", "a.ts"]);
		expect(editorParams(api.activePanel)?.copy).toBe(1);
	});

	it("takes its new path in its place", () => {
		const { api, open, tabs } = dock();
		open("src/a.ts");
		open("b.ts");
		act(() =>
			moveTabs(
				api,
				(params) =>
					params.path.startsWith("src/")
						? { ...params, path: params.path.replace("src/", "lib/") }
						: null,
				(params) => params.path
			)
		);
		expect(api.activeGroup!.panels.map((pane) => editorParams(pane)?.path)).toEqual([
			"lib/a.ts",
			"b.ts",
		]);
		expect(tabs()).toHaveLength(2);
		expect(editorParams(api.activePanel)?.path).toBe("b.ts");
	});

	it("is remembered in the order you were in them", () => {
		const { api, open } = dock();
		open("a.ts");
		open("b.ts");
		open("a.ts");
		expect(recentFiles(api).map((id) => editorParams(api.getPanel(id))?.path)).toEqual([
			"a.ts",
			"b.ts",
		]);
	});
});

describe("closing a tab", () => {
	it("waits for its question", async () => {
		const { api, open, tabs } = dock();
		open("a.ts");
		const pane = api.activePanel!;
		const ask = vi.fn(async () => false);
		const undo = guardClose(pane.id, ask);
		expect(closePanel(pane)).toBe(false);
		await vi.waitFor(() => expect(ask).toHaveBeenCalled());
		expect(tabs()).toEqual(["a.ts"]);
		ask.mockResolvedValue(true);
		await act(async () => void closePanel(pane));
		await vi.waitFor(() => expect(tabs()).toEqual([]));
		undo();
	});
});
