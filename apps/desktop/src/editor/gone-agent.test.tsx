// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A tab with text you didn't save, whose agent was deleted from another
// device: the text stays to be read and copied.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import * as clipboard from "@/native/clipboard";
import type { FilesAt } from "@maxhq/shared/bindings";
import type { TextBuffer } from "@maxhq/shared/editor/documents";
import { NOW } from "@maxhq/shared/test/build";

import { EditorPaneFor } from "./editor-pane";
import { holdSession } from "./sessions";

const texts = vi.hoisted(() => ({ type: (() => {}) as (text: string) => void }));
vi.mock("./buffer", () => ({
	makeBuffer: (_: unknown, text: string): TextBuffer => {
		const watching = new Set<() => void>();
		let state = 1;
		texts.type = (next) => {
			text = next;
			state += 1;
			for (const one of watching) one();
		};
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
vi.mock("./code-host", () => ({
	CodeHost: ({ buffer, readOnly }: { buffer: TextBuffer; readOnly: boolean }) => (
		<pre data-read-only={readOnly}>{buffer.text()}</pre>
	),
	keepCode: () => {},
}));
vi.mock("./monaco", () => ({
	loadMonaco: () => new Promise(() => {}),
	warmMonaco: () => {},
	monacoNow: () => {
		throw new Error("not here");
	},
}));

const stops: (() => void)[] = [];
afterEach(() => {
	for (const stop of stops.splice(0)) stop();
	vi.restoreAllMocks();
	localStorage.clear();
});

const PATH = "README.md";

it("keeps text you'd lose when its agent is deleted elsewhere, and only that", async () => {
	const copy = vi.spyOn(clipboard, "writeClipboardText").mockResolvedValue(undefined);
	const source = mockSource({ now: () => NOW, tick: false });
	let taken: Services | null = null;
	const Take = () => {
		taken = useServices();
		return null;
	};
	const shown = (at?: FilesAt) => (
		<ServicesProvider source={source}>
			<Take />
			{at ? <EditorPaneFor id="one" at={at} path={PATH} look="text" visible /> : null}
		</ServicesProvider>
	);
	const { rerender } = render(shown());
	const services = taken! as Services;
	const agents = () => services.view.getState().view.tables.agent;
	await waitFor(() => expect(agents().size).toBeGreaterThan(0));
	const lead = [...agents().values()].find(
		(one) => one.parent === null && one.control === "held"
	)!;
	const at: FilesAt = { kind: "agent", agent: lead.id };
	const { held, release } = holdSession(services, at);
	stops.push(release);
	await act(() => held.session.documents.open(PATH));
	rerender(shown(at));
	expect(await screen.findByText(/Example app/)).toBeInTheDocument();

	act(() => texts.type("words of mine"));
	await act(async () => void (await source.deleteAgent(lead.id)));
	expect(agents().has(lead.id)).toBe(false);
	expect(screen.getByRole("alert")).toHaveTextContent("your changes can't be saved");
	const text = screen.getByText("words of mine");
	expect(text).toHaveAttribute("data-read-only", "true");
	fireEvent.click(screen.getByRole("button", { name: "Copy its text" }));
	expect(copy).toHaveBeenCalledWith("words of mine");
});
