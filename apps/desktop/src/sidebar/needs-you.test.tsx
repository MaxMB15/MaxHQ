// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { ServicesProvider } from "@/app/services";
import { AGENT, fakeSource, heldAgent, installBrowserFakes } from "@/composer/testing";
import type { AttentionEvent } from "@maxhq/shared/bindings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { formatClock } from "@maxhq/shared/status/format";
import { agent, attention, entities, MIN, NOW } from "@maxhq/shared/test/build";

import { NeedsYou } from "./projects";

beforeAll(installBrowserFakes);
afterEach(cleanup);

/** An action `owner` asked `ago` before now. */
const action = (
	id: string,
	owner: string,
	ago: number,
	over: { fallbackAt?: number; laterUntil?: number } = {}
): AttentionEvent =>
	attention({
		id,
		agent: owner,
		kind: "action",
		summary: `Plug in ${id}`,
		options: [],
		created_at: NOW - ago,
		action: {
			ask: {
				title: `Plug in ${id}`,
				why: "To test",
				need: over.fallbackAt ? "optional" : "required",
				fallback: over.fallbackAt ? "use the emulator" : null,
				device: "dev-mac",
				device_name: "Mac",
			},
			clock: {
				alerted_at: NOW - ago,
				fallback_at: over.fallbackAt ?? null,
				later_until: over.laterUntil ?? null,
			},
			item: `maxhq-action-${id}`,
		},
	});

const show = () => {
	const { source } = fakeSource({
		agent: heldAgent({ activity: { state: "needs_input", attention: "x1" } }),
		more: entities({
			agents: [
				agent({
					id: "asks",
					title: "Fix flaky test",
					activity: { state: "needs_input", attention: "q1" },
				}),
				agent({ id: "works", title: "Android smoke test", activity: { state: "busy" } }),
				agent({ id: "later", title: "Printer driver", activity: { state: "idle" } }),
			],
			attention: [
				attention({ id: "q1", agent: "asks", kind: "question", created_at: NOW - MIN }),
				action("x1", AGENT, 20 * MIN),
				action("x2", AGENT, 10 * MIN),
				action("x3", "works", 30 * MIN, { fallbackAt: NOW + 15 * MIN }),
				action("x4", "later", 50 * MIN, { laterUntil: NOW + 60 * MIN }),
			],
		}),
	});
	render(
		<ServicesProvider source={source}>
			<FixedNow value={NOW}>
				<NeedsYou />
			</FixedNow>
		</ServicesProvider>
	);
};

const rows = (box: HTMLElement) =>
	within(box)
		.getAllByRole("button")
		.map((button) => button.textContent);

describe("Needs you", () => {
	it("lists the questions first, then one row per agent's actions with its age, and folds Later", async () => {
		show();
		const box = await screen.findByRole("region", { name: "3 agents need you" });
		expect(rows(box)).toEqual([
			"Fix flaky testQuestion",
			"Android smoke test15m left",
			"Fix login2 to do · 20m",
			"Later1",
		]);
		fireEvent.click(within(box).getByRole("button", { name: /^Later/ }));
		expect(rows(box).at(-1)).toBe(`Printer driveruntil ${formatClock(NOW + 60 * MIN)}`);
	});

	it("scrolls its rows by itself and keeps its heading and first rows", async () => {
		show();
		const box = await screen.findByRole("region", { name: "3 agents need you" });
		// It gives way to an open run card, down to a row and a half.
		expect(box).toHaveClass("shrink-99", "min-h-[70px]");
		const rowsIn = box.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
		expect(within(rowsIn).getAllByRole("button")).toHaveLength(rows(box).length);
		expect(rowsIn).not.toContainElement(within(box).getByText("Needs you"));
	});

	it("names the actions on hover, and pulses a new required one", async () => {
		show();
		const box = await screen.findByRole("region", { name: "3 agents need you" });
		const login = within(box).getByRole("button", { name: /^Fix login/ });
		expect(login).toHaveAttribute("title", "Plug in x1\nPlug in x2");
		expect(login.querySelector("svg")).toHaveClass("animate-needs-you");
		const optional = within(box).getByRole("button", { name: /^Android smoke test/ });
		expect(optional.querySelector("svg")).not.toHaveClass("animate-needs-you");
	});
});
