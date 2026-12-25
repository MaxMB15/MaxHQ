// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A quiet agent in the sidebar, the choice in an agent's and a project's
// menu, and the device's rows in settings.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { AgentNotifyRows } from "@/settings/agent-notify";
import { NOTIFY_DEFAULTS } from "@maxhq/shared/bindings";
import { BUNDLE } from "@maxhq/shared/data/mock-started";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const renderApp = () => {
	const source = mockSource({ now: () => NOW, tick: false });
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	return source;
};

const rowOf = async (agent: string): Promise<HTMLElement> =>
	waitFor(() => {
		const row = document.querySelector<HTMLElement>(`[data-agent-row="${agent}"]`);
		if (!row) throw new Error(`no row for ${agent}`);
		return row;
	});

const openChoices = async (from: HTMLElement) => {
	fireEvent.contextMenu(from);
	const trigger = await screen.findByRole("menuitem", { name: /^Notifications/ });
	fireEvent.click(trigger);
	return screen.findByRole("menuitemradio", { name: "Everything" });
};

describe("a quiet agent", () => {
	it("shows in the sidebar with who started it, and you can turn it on", async () => {
		const source = renderApp();
		const setInbox = vi.spyOn(source, "setInbox");
		const row = await rowOf(BUNDLE);
		const mark = "Quiet, started by Release checklist";
		expect(within(row).getByTitle(mark)).toBeTruthy();

		const everything = await openChoices(row);
		const settled = screen.getByRole("menuitemradio", { name: /^Default/ });
		expect(settled.getAttribute("aria-checked")).toBe("true");
		expect(settled.textContent).toContain("asked when it started this agent");
		fireEvent.click(everything);
		expect(setInbox).toHaveBeenCalledWith([BUNDLE], { change: "notify", level: "everything" });
		await waitFor(() => expect(within(row).queryByTitle(mark)).toBeNull());
	});
});

describe("the device's rows", () => {
	it("show the defaults and save a change with the rest", () => {
		const save = vi.fn();
		const saver = { save, noteFor: () => null };
		render(
			<AgentNotifyRows kept={undefined} why={{ off: false, reason: null }} saver={saver} />
		);
		const agents = screen.getByRole("group", { name: "Agents notify you about" });
		expect(
			within(agents).getByRole("button", { name: "Everything" }).getAttribute("aria-pressed")
		).toBe("true");
		const elsewhere = screen.getByRole("group", { name: "Sessions outside your projects" });
		fireEvent.click(within(elsewhere).getByRole("button", { name: "Nothing" }));
		const { agents: all } = NOTIFY_DEFAULTS;
		expect(save).toHaveBeenCalledWith(
			{ agents: all, elsewhere: "nothing", quiet_agents: true },
			"elsewhere"
		);
		fireEvent.click(screen.getByRole("switch", { name: "Agents may start quiet agents" }));
		expect(save).toHaveBeenLastCalledWith(
			{ agents: all, elsewhere: "needs_you", quiet_agents: false },
			"quiet_agents"
		);
	});

	it("say why a device can't take a change", () => {
		const why = "devbox's maxd is too old for these. Update it first.";
		render(
			<AgentNotifyRows
				kept={undefined}
				why={{ off: true, reason: why }}
				saver={{ save: vi.fn(), noteFor: () => null }}
			/>
		);
		expect(screen.getByText(why)).toBeTruthy();
		for (const button of screen.getAllByRole("button")) {
			expect((button as HTMLButtonElement).disabled).toBe(true);
		}
	});
});
