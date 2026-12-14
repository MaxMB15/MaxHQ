// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import type { RunGate } from "@maxhq/shared/bindings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore, type SidebarMode } from "@maxhq/shared/ui/store";

import { openRunGate, openRunGateNow, resetRunGateOpen } from "./run-gate-store";
import { gate, GATE_TITLE as TITLE, RUN_URL, withGates } from "./run-gate-testing";

const renderApp = (gates: RunGate[], mode: SidebarMode = "projects") => {
	const source = withGates(mockSource({ now: () => NOW, tick: false }), gates);
	const ui = createUiStore();
	ui.getState().setMode(mode);
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	return { source, ui };
};

afterEach(() => {
	cleanup();
	resetRunGateOpen();
});

describe("the sidebar's runs that wait for your review", () => {
	it("lists each run with how long it has waited, in both modes", async () => {
		renderApp([gate()]);
		const list = await screen.findByRole("region", { name: "1 run waiting for your review" });
		const row = within(list).getByRole("button", { name: new RegExp(TITLE) });
		expect(row).toHaveTextContent("12m");
		expect(row).toHaveAttribute("aria-expanded", "false");
		cleanup();

		renderApp([gate()], "devices");
		expect(
			await screen.findByRole("region", { name: "1 run waiting for your review" })
		).toBeInTheDocument();
	});

	it("opens a card with the run's facts and a link to review it on GitHub", async () => {
		renderApp([gate()]);
		const row = await screen.findByRole("button", { name: new RegExp(TITLE) });
		fireEvent.click(row);
		expect(row).toHaveAttribute("aria-expanded", "true");
		const card = screen.getByRole("region", { name: TITLE });
		expect(card).toHaveTextContent("octo/app");
		expect(card).toHaveTextContent("Release · release.yml · Run #58");
		expect(card).toHaveTextContent("Started by octo");
		expect(card).toHaveTextContent("v0.1.12 4f1c2a9 chore(release): v0.1.12");
		expect(card).toHaveTextContent("macos-signing · reviewers: octo");
		expect(card).toHaveTextContent("sign-macos, sign-fleet, sign-android +3 more");
		expect(card).toHaveTextContent("12 min, on devbox");
		const link = within(card).getByRole("link", { name: "Review on GitHub" });
		expect(link).toHaveAttribute("href", RUN_URL);
		expect(link).toHaveAttribute("target", "_blank");

		// A second click closes it.
		fireEvent.click(row);
		expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
	});

	it("says when GitHub won't let you review it", async () => {
		renderApp([gate({ you_may_review: false, reviewers: ["ops"] })]);
		fireEvent.click(await screen.findByRole("button", { name: new RegExp(TITLE) }));
		expect(screen.getByRole("region", { name: TITLE })).toHaveTextContent(
			"GitHub doesn't let you review this run, so someone else has to: ops."
		);
	});

	it("opens the card the bell or a notification asks for", async () => {
		renderApp([
			gate(),
			gate({ id: "0199a7c2-0000-7000-8000-0000000000e2", environment: "production" }),
		]);
		await screen.findByRole("region", { name: "2 runs waiting for your review" });
		act(() => openRunGate("0199a7c2-0000-7000-8000-0000000000e2"));
		const card = await screen.findByRole("region", {
			name: "app v0.1.12 waits for production",
		});
		expect(card).toBeInTheDocument();
		expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
		expect(openRunGateNow()).toBe("0199a7c2-0000-7000-8000-0000000000e2");
	});

	it("opens a gate's card from a click on its notification", async () => {
		const source = withGates(mockSource({ now: () => NOW, tick: false }), [gate()]);
		let focus: (agent: string) => void = () => {};
		Object.assign(source, {
			onFocusAgent: async (onFocus: typeof focus) => {
				focus = onFocus;
				return () => {};
			},
		});
		const ui = createUiStore();
		render(
			<FixedNow value={NOW}>
				<App source={source} ui={ui} />
			</FixedNow>
		);
		await screen.findByRole("region", { name: "1 run waiting for your review" });
		const selected = ui.getState().selectedAgent;
		// The notification names the gate where an agent would be.
		act(() => focus(gate().id));
		expect(await screen.findByRole("region", { name: TITLE })).toBeInTheDocument();
		expect(ui.getState().selectedAgent).toBe(selected);
	});

	it("hides once no run waits", async () => {
		renderApp([]);
		await screen.findAllByRole("button", { name: /Agents|Devices/ });
		await waitFor(() =>
			expect(screen.queryByRole("region", { name: /waiting for your review/ })).toBeNull()
		);
	});
});
