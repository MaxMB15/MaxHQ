// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render } from "@testing-library/react";
import { type DockviewApi, DockviewReact } from "dockview-react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dockGroup, splitGroup } from "./commands";
import { targetAt } from "./drop";
import { AGENT_PANE, createPanes } from "./panes";
import { hasRoom, holdLeast, refuseTightDrops } from "./room";

// A real dockview instance in a box of this size. jsdom lays nothing out, so
// a part's box is what dockview wrote on it, or on the view it's in.
const dock = (width: number, height: number) => {
	let api: DockviewApi | undefined;
	const { container } = render(
		<DockviewReact
			components={{ [AGENT_PANE]: () => null }}
			tabComponents={{ [AGENT_PANE]: () => null }}
			dndStrategy="pointer"
			onReady={(event) => {
				api = event.api;
			}}
		/>
	);
	const root = container.querySelector<HTMLElement>(".dv-dockview");
	if (!api || !root) throw new Error("dockview didn't start");
	const held = api;
	act(() => held.layout(width, height, true));
	const boxOf = (element: Element): { x: number; y: number; w: number; h: number } => {
		const view = element.closest<HTMLElement>(".dv-view");
		if (!view || !root.contains(view)) return { x: 0, y: 0, w: width, h: height };
		const around = boxOf(view.parentElement!);
		const px = (text: string, or: number) => (text === "" ? or : Number.parseFloat(text));
		return {
			x: around.x + px(view.style.left, 0),
			y: around.y + px(view.style.top, 0),
			w: px(view.style.width, around.w),
			h: px(view.style.height, around.h),
		};
	};
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
		this: Element
	) {
		const { x, y, w, h } = boxOf(this);
		if (this.matches(".dv-tabs-and-actions-container")) return new DOMRect(x, y, w, 32);
		return new DOMRect(x, y, w, h);
	});
	return { api: held, root };
};

const add = (
	api: DockviewApi,
	id: string,
	beside?: string,
	direction: "within" | "right" | "below" = "within"
) =>
	act(() => {
		api.addPanel({
			id,
			component: AGENT_PANE,
			title: id,
			position: beside ? { referencePanel: beside, direction } : undefined,
		});
	});

const groupOf = (api: DockviewApi, id: string) => api.getPanel(id)!.group;

const widths = (api: DockviewApi) => api.groups.map((group) => Math.round(group.api.width));

afterEach(() => {
	vi.restoreAllMocks();
});

describe("room for another pane", () => {
	it("counts every pane in the row, which dockview shares out evenly", () => {
		const { api } = dock(668, 515);
		add(api, "a");
		expect(hasRoom(api, groupOf(api, "a"), "right")).toBe(true);
		add(api, "b", "a", "right");
		// Two of 334 px, but three would be 222.
		expect(hasRoom(api, groupOf(api, "a"), "right")).toBe(false);
		expect(hasRoom(api, groupOf(api, "a"), "below")).toBe(true);
		expect(hasRoom(api, null, "right")).toBe(false);
	});

	it("halves a pane whose row runs the other way", () => {
		const { api } = dock(960, 700);
		add(api, "a");
		add(api, "b", "a", "right");
		add(api, "c", "b", "below");
		// Half of 480 px, less the gap between them.
		expect(hasRoom(api, groupOf(api, "b"), "right")).toBe(true);
		add(api, "d", "c", "right");
		// A third pane beside a would leave c and d 160 px each.
		expect(hasRoom(api, groupOf(api, "a"), "right")).toBe(false);
		// Three rows of 700 px would.
		expect(hasRoom(api, groupOf(api, "b"), "below")).toBe(true);
		add(api, "e", "b", "below");
		expect(hasRoom(api, groupOf(api, "b"), "below")).toBe(false);
	});

	it("doesn't count the pane that moves", () => {
		const { api } = dock(720, 600);
		add(api, "a");
		add(api, "b", "a", "right");
		add(api, "c", "b", "right");
		expect(hasRoom(api, groupOf(api, "a"), "right")).toBe(false);
		expect(hasRoom(api, groupOf(api, "a"), "right", groupOf(api, "c"))).toBe(true);
	});

	it("still counts the panes a maximized one hides", () => {
		const { api } = dock(800, 600);
		add(api, "a");
		add(api, "b", "a", "right");
		act(() => groupOf(api, "a").api.maximize());
		expect(hasRoom(api, groupOf(api, "a"), "right")).toBe(true);
		act(() => groupOf(api, "a").api.exitMaximized());
		add(api, "c", "b", "right");
		act(() => groupOf(api, "a").api.maximize());
		expect(hasRoom(api, groupOf(api, "a"), "right")).toBe(false);
	});

	it("says yes while nothing is on screen", () => {
		const { api } = dock(0, 0);
		add(api, "a");
		expect(hasRoom(api, groupOf(api, "a"), "right")).toBe(true);
		expect(hasRoom(api, null, "below")).toBe(true);
	});
});

describe("without room", () => {
	it("a split leaves the panes as they are, and a maximized one stays so", () => {
		const { api } = dock(668, 515);
		add(api, "a");
		add(api, "b", "a", "right");
		add(api, "c", "b");
		act(() => expect(splitGroup(api, groupOf(api, "c"), "right")).toBe(false));
		expect(api.groups).toHaveLength(2);
		act(() => groupOf(api, "c").api.maximize());
		act(() => expect(splitGroup(api, groupOf(api, "c"), "right")).toBe(false));
		expect(api.groups).toHaveLength(2);
		expect(groupOf(api, "c").api.isMaximized()).toBe(true);
	});

	it("what would open beside a pane opens as its tab", () => {
		const { api } = dock(668, 515);
		const panes = createPanes((params) => params.kind);
		act(() => {
			panes.attach(api);
			panes.open("one");
			panes.open("two", { split: true });
			panes.open("three", { split: true });
		});
		expect(api.groups).toHaveLength(2);
		expect(api.panels).toHaveLength(3);
		expect(api.activeGroup?.panels).toHaveLength(2);
	});

	it("a drop on a side lands in the middle", () => {
		const { api, root } = dock(668, 515);
		add(api, "a");
		add(api, "b", "a", "right");
		const near = targetAt(api, root, 40, 250);
		expect(near?.spot).toEqual({ group: groupOf(api, "a").id, side: "center" });
		expect(targetAt(api, root, 160, 500)?.spot.side).toBe("bottom");
	});

	it("a tab you drag to a side stays where it was, and still moves among tabs", () => {
		const { api } = dock(668, 515);
		add(api, "a");
		add(api, "b", "a", "right");
		add(api, "c", "b");
		type Over = Parameters<Parameters<DockviewApi["onWillShowOverlay"]>[0]>[0];
		let over: (event: Over) => void = () => undefined;
		const stop = refuseTightDrops(
			Object.create(api, {
				onWillShowOverlay: {
					value: (listener: typeof over) => {
						over = listener;
						return { dispose: () => undefined };
					},
				},
				groups: { get: () => api.groups },
				getGroup: { value: (id: string) => api.getGroup(id) },
			}) as DockviewApi
		);
		const refused = (panel: string, kind: string, position: string) => {
			const preventDefault = vi.fn();
			const { id: groupId } = groupOf(api, panel);
			over({
				kind,
				position,
				group: groupOf(api, "a"),
				getData: () => ({ groupId, panelId: panel }),
				preventDefault,
			} as unknown as Over);
			return preventDefault.mock.calls.length > 0;
		};
		expect(refused("c", "content", "left")).toBe(true);
		expect(refused("c", "edge", "right")).toBe(true);
		expect(refused("c", "content", "center")).toBe(false);
		expect(refused("c", "content", "bottom")).toBe(false);
		// Its own pane goes with a tab that's alone in it.
		act(() => api.removePanel(api.getPanel("c")!));
		expect(refused("b", "content", "left")).toBe(false);
		for (const kind of ["tab", "header_space"]) expect(refused("a", kind, "left")).toBe(false);
		stop();
	});

	it("a floating pane docks as a tab", () => {
		const { api } = dock(668, 515);
		add(api, "a");
		add(api, "b", "a", "right");
		add(api, "c", "b");
		act(() => api.addFloatingGroup(api.getPanel("c")!));
		act(() => dockGroup(api, groupOf(api, "c")));
		expect(api.groups).toHaveLength(2);
		expect(groupOf(api, "c").id).toBe(groupOf(api, "a").id);
	});
});

describe("dragging a border", () => {
	const drag = (root: HTMLElement, by: number) => {
		const border = root.querySelector(".dv-sash")!;
		act(() => {
			fireEvent.pointerDown(border, { clientX: 400 });
			fireEvent.pointerMove(document, { clientX: 400 + by });
			fireEvent.pointerUp(document, { clientX: 400 + by });
		});
	};

	it("stops at the least, both ways", () => {
		const { api, root } = dock(800, 600);
		const stop = holdLeast(root, api);
		add(api, "a");
		add(api, "b", "a", "right");
		drag(root, -390);
		expect(widths(api)).toEqual([240, 560]);
		drag(root, 390);
		expect(widths(api)).toEqual([560, 240]);
		stop();
	});

	it("leaves a pane that's smaller already as it is, and lets it grow", () => {
		const { api, root } = dock(400, 600);
		const stop = holdLeast(root, api);
		add(api, "a");
		add(api, "b", "a", "right");
		expect(widths(api)).toEqual([200, 200]);
		drag(root, -60);
		expect(widths(api)).toEqual([200, 200]);
		// A window made smaller still shrinks them.
		act(() => api.layout(300, 600, true));
		expect(widths(api)).toEqual([150, 150]);
		stop();
	});
});
