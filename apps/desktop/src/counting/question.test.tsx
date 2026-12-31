// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { ServicesProvider, useServices, type Services } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { PrivacySettings } from "@/settings/privacy-settings";
import { toursOf } from "@/tour/store";
import type { Activity, Agent, Counting } from "@maxhq/shared/bindings";
import { NO_COUNTING } from "@maxhq/shared/data/mock-counting";
import { all, type ViewState } from "@maxhq/shared/view/replica";
import type { TourRun } from "@maxhq/shared/tour/run";
import { createUiStore } from "@maxhq/shared/ui/store";

import { CountingQuestion } from "./question";

const OPEN: Counting = { ...NO_COUNTING, off: null };

const show = async (counting: Counting) => {
	const source = mockSource({ tick: false, counting });
	const allow = vi.spyOn(source, "allowCounting");
	const count = vi.spyOn(source, "countToday");
	let services: Services | undefined;
	const Grab = () => {
		services = useServices();
		return null;
	};
	await act(async () => {
		render(
			<ServicesProvider source={source} ui={createUiStore()}>
				<Grab />
				<CountingQuestion />
				<PrivacySettings />
			</ServicesProvider>
		);
	});
	return { services: services!, allow, count };
};

const setTables = (services: Services, tables: (view: ViewState) => object) =>
	act(async () => {
		services.view.setState(({ view }) => ({
			view: { ...view, tables: { ...view.tables, ...tables(view) } },
		}));
	});

const setAgents = (services: Services, activity: (agent: Agent) => Activity["state"]) =>
	setTables(services, (view) => ({
		agent: new Map(
			all(view, "agent").map((agent) => [
				agent.id,
				{ ...agent, activity: { state: activity(agent) } },
			])
		),
	}));

const isLead = (agent: Agent) => agent.control === "held" && agent.parent === null;

/** Nothing waits on you, and MaxHQ's own agents work. */
const busy = async (services: Services) => {
	await setTables(services, () => ({
		attention: new Map(),
		run_gate: new Map(),
		merge_wait: new Map(),
		device_tasks: new Map(),
	}));
	await setAgents(services, (agent) => (isLead(agent) ? "busy" : "idle"));
};

const finish = (services: Services) => setAgents(services, () => "idle");

const question = () => screen.queryByRole("alertdialog", { name: "Can we count you?" });
/** Waits for the dialog to fade out. */
const gone = () => waitFor(() => expect(question()).toBeNull());

const press = (name: string) =>
	act(async () => {
		fireEvent.click(screen.getByRole("button", { name }));
	});

/** The app, with the question due. */
const due = async () => {
	const app = await show(OPEN);
	await busy(app.services);
	await finish(app.services);
	return app;
};

let focus: MockInstance<() => boolean>;

beforeEach(() => {
	localStorage.clear();
	focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

describe("the question whether MaxHQ may count you", () => {
	it("comes once a turn finished, not before", async () => {
		const { services } = await show(OPEN);
		expect(question()).toBeNull();
		await busy(services);
		expect(question()).toBeNull();
		await finish(services);
		expect(question()).toBeInTheDocument();
	});

	it("waits for a tour to end", async () => {
		const { services } = await show(OPEN);
		const tour = (run: object | null) =>
			act(async () => toursOf(services).store.setState({ run: run as TourRun | null }));
		await busy(services);
		await tour({});
		await finish(services);
		expect(question()).toBeNull();
		await tour(null);
		expect(question()).toBeInTheDocument();
	});

	it("never comes where nothing can be sent, or after an answer", async () => {
		for (const counting of [NO_COUNTING, { ...OPEN, allowed: false }]) {
			const { services } = await show(counting);
			await busy(services);
			await finish(services);
			expect(question()).toBeNull();
		}
	});

	it("says all that a yes sends, and opens on the no", async () => {
		await due();
		const box = question()!;
		for (const text of [
			"MaxHQ never collects data about you.",
			"That someone used MaxHQ today",
			"this week, this month or ever, and once if they're still here after 30 days",
			"The kind of device",
			"MaxHQ's version",
			"There's no name or ID in it, nothing about how you use MaxHQ",
			"You can change this in Settings.",
		]) {
			expect(box).toHaveTextContent(text);
		}
		expect(within(box).getAllByRole("listitem")).toHaveLength(4);
		expect(within(box).getByRole("link", { name: "Privacy policy" })).toBeInTheDocument();
		// The message's own words are in Settings alone.
		expect(box).not.toHaveTextContent(OPEN.message);
		// The dialog moves the focus a moment after it opens.
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "No, not now" })).toHaveFocus()
		);
	});

	it("waits for the window to have the focus, and for other dialogs and menus", async () => {
		focus.mockReturnValue(false);
		await due();
		expect(question()).toBeNull();
		const other = document.createElement("div");
		other.setAttribute("role", "dialog");
		await act(async () => {
			document.body.append(other);
		});
		focus.mockReturnValue(true);
		await act(async () => {
			window.dispatchEvent(new Event("focus"));
		});
		expect(question()).toBeNull();
		await act(async () => {
			other.remove();
		});
		await waitFor(() => expect(question()).toBeInTheDocument());
	});

	it("waits until you stop typing", async () => {
		const field = document.body.appendChild(document.createElement("input"));
		fireEvent.keyDown(field, { key: "a" });
		await due();
		expect(question()).toBeNull();
		await waitFor(() => expect(question()).toBeInTheDocument(), { timeout: 3000 });
		field.remove();
	});

	it("takes closing it for a no", async () => {
		const { allow } = await due();
		await act(async () => {
			fireEvent.keyDown(question()!, { key: "Escape" });
		});
		expect(allow).toHaveBeenCalledExactlyOnceWith(false);
		await gone();
	});

	it.each([
		["Yes, that's fine", true],
		["No, not now", false],
	])("takes %s and is gone for good", async (name, allowed) => {
		const { allow, count } = await due();
		await press(name);
		expect(allow).toHaveBeenCalledExactlyOnceWith(allowed);
		expect(count).toHaveBeenCalledTimes(allowed ? 1 : 0);
		await gone();
		const toggle = screen.getByRole("switch", { name: "Count this device" });
		expect(toggle.getAttribute("aria-checked")).toBe(String(allowed));
	});
});

describe("the Privacy card", () => {
	it("shows what was sent last, word for word, and turns off", async () => {
		const message =
			'{"system":"mac","version":"1.1.1","week":false,"month":false,"first":false,"stayed":false}';
		const { allow } = await show({ ...OPEN, allowed: true, last: { at: Date.now(), message } });
		expect(screen.getByText(message)).toBeInTheDocument();
		await act(async () => {
			fireEvent.click(screen.getByRole("switch", { name: "Count this device" }));
		});
		expect(allow).toHaveBeenCalledExactlyOnceWith(false);
		expect(screen.getByRole("switch", { name: "Count this device" })).not.toBeChecked();
	});

	it("says which variable turned it off, with a switch that can't move", async () => {
		await show({ ...OPEN, allowed: true, off: { kind: "variable", name: "DO_NOT_TRACK" } });
		const toggle = screen.getByRole("switch", { name: "Count this device" });
		expect(toggle).not.toBeChecked();
		expect(toggle).toHaveAttribute("aria-disabled", "true");
		expect(screen.getByText(/DO_NOT_TRACK is set on this computer/)).toBeInTheDocument();
	});
});
