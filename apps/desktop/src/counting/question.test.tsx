// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

const question = () => screen.queryByRole("region", { name: "Can we count you?" });
const press = (name: string) =>
	act(async () => {
		fireEvent.click(screen.getByRole("button", { name }));
	});

beforeEach(() => localStorage.clear());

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

	it("gives yes and no the same look, and shows the exact message", async () => {
		const { services } = await show(OPEN);
		await busy(services);
		await finish(services);
		const [no, yes] = ["No", "Yes"].map((name) => screen.getByRole("button", { name }));
		expect(yes!.className).toBe(no!.className);
		const box = question()!;
		expect(box).not.toHaveTextContent(OPEN.message);
		await press("Show the exact message");
		expect(box).toHaveTextContent(OPEN.message);
	});

	it.each([
		["Yes", true],
		["No", false],
		["Close, which means no", false],
	])("takes %s and is gone for good", async (name, allowed) => {
		const { services, allow, count } = await show(OPEN);
		await busy(services);
		await finish(services);
		await press(name);
		expect(allow).toHaveBeenCalledExactlyOnceWith(allowed);
		expect(count).toHaveBeenCalledTimes(allowed ? 1 : 0);
		expect(question()).toBeNull();
		const toggle = screen.getByRole("switch", { name: "Count this device" });
		expect(toggle.getAttribute("aria-checked")).toBe(String(allowed));
	});
});

describe("the Privacy card", () => {
	it("shows what was sent last, word for word, and turns off", async () => {
		const message =
			'{"system":"mac","version":"1.1.1","week":false,"month":false,"stayed":false}';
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
