// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Goes through each tour in the app itself, on sample data. Every step has
// to find its control by its mark, so a redesign that drops one fails here
// and not on someone's first day.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Shell } from "@/App";
import { type Services, ServicesProvider, useServices } from "@/app/services";
import { openViewLink } from "@/app/view-link";
import { mockSource } from "@/data/mock-source";
import { goToPart } from "@/layout/parts";
import { SETTLE_MS } from "@/lib/meant-keys";
import * as sampleFolder from "@/native/sample";
import { draftsOf } from "@/new-agent/store";
import { openSettings } from "@/settings/store";
import type { MockOptions } from "@maxhq/shared/data/mock-source";
import { parseViewLink } from "@maxhq/shared/guide/view-link";
import { TOUR_MARKS, type TourMark } from "@maxhq/shared/tour/marks";
import type { TourId } from "@maxhq/shared/tour/tour";
import { createUiStore } from "@maxhq/shared/ui/store";

import { marked } from "./mark";
import { startTour, tourPrefsOf, toursOf } from "./store";

// Every mark some step lit up or waited for, for the last test.
const seen = new Set<TourMark>();

let services: Services;
const grab = (now: Services) => {
	services = now;
};
const Grab = () => {
	const now = useServices();
	useLayoutEffect(() => grab(now), [now]);
	return null;
};

const open = async (options: MockOptions = {}) => {
	const source = mockSource({ tick: false, stepMs: 20, ...options });
	render(
		<ServicesProvider source={source} ui={createUiStore()}>
			<Grab />
			<Shell />
		</ServicesProvider>
	);
	await screen.findByRole("navigation", { name: "Agents" });
	await waitFor(() => expect(services.view.getState().status.state).toBe("ready"));
	return source;
};

const card = () => screen.getByRole("region", { name: /^Tour: / });
const button = (name: string | RegExp) => within(card()).getByRole("button", { name });
const says = (title: string) => within(card()).findByRole("heading", { name: title });

/** Waits until what the tour gave the focus takes your keys. */
const settled = () => {
	const from = Date.now();
	return waitFor(() => expect(Date.now() - from).toBeGreaterThan(SETTLE_MS));
};

/** Waits for the step `title` with its control lit, and gives the control. */
const lit = async (title: string, mark: TourMark): Promise<HTMLElement> => {
	await says(title);
	await waitFor(() => expect(toursOf(services).store.getState().card?.spot).not.toBeNull());
	expect(toursOf(services).store.getState().card?.look.mark).toBe(mark);
	seen.add(mark);
	return marked(mark)[0]!;
};

beforeEach(() => {
	// jsdom has no layout, so everything that's on the page gets a size.
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
		() => new DOMRect(200, 100, 200, 40)
	);
	vi.spyOn(Element.prototype, "getClientRects").mockImplementation(
		() => [new DOMRect(200, 100, 200, 40)] as unknown as DOMRectList
	);
	Element.prototype.scrollIntoView = () => undefined;
	vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1200);
	vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the first tour", () => {
	/** From the first screen to an agent that has its task. */
	const toAgent = async () => {
		fireEvent.click(await screen.findByRole("button", { name: "Show me around" }));
		await says("Make a sample project");
		fireEvent.click(button("Make it"));
		fireEvent.click(await lit("Open New agent", "new-agent"));
		await lit("Give it the task", "start-agent");
		const form = screen.getByRole("dialog", { name: "New agent" });
		expect(within(form).getByLabelText("First message")).toHaveValue(
			"Change the heading in index.html from Hello to Welcome. Change nothing else."
		);
		expect(within(form).getByRole("combobox", { name: /^Mode,/ })).toHaveTextContent(
			"Ask first"
		);
		// The button to press has a ring of its own.
		expect(toursOf(services).store.getState().card?.press).not.toBeNull();
		seen.add("start");
		fireEvent.click(within(form).getByRole("button", { name: /Start agent/ }));
	};

	/** From an agent with its task to the card that offers the dispatcher. */
	const toQuick = async () => {
		const asks = await lit("Answer what it asks", "answer");
		// Never in the field that denies it, where Enter would say no.
		expect(document.activeElement?.closest(".answer-field") ?? null).toBeNull();
		fireEvent.click(within(asks).getByRole("button", { name: /Allow once/ }));
		fireEvent.click(await lit("See what it changed", "changes"));
		seen.add("changes-pane");
		await says("Now the quick way");
	};

	/** Sends what the tour filled in, and gives the box and what drops from it. */
	const send = async (title: string, start: string) => {
		const box = await lit(title, "dispatcher");
		const field = within(box).getByRole("textbox", { name: "Ask the dispatcher" });
		await waitFor(() => expect(field.textContent).toMatch(new RegExp(`^${start}`)));
		await settled();
		fireEvent.keyDown(field, { key: "Enter", code: "Enter" });
		return box;
	};

	const tasks = () =>
		[...services.view.getState().view.tables.device_tasks.values()].flatMap((d) => d.tasks);

	it("goes on with the dispatcher: a question, some work and a task, then takes it all away", async () => {
		await open({ scenario: "first_run" });
		await toAgent();
		await toQuick();
		fireEvent.click(button("Show me"));

		const box = await send("Ask it something", "What did my agent in maxhq-sample");
		await says("That's a small chat");
		expect(await within(box).findByText("The heading says Welcome now.")).toBeInTheDocument();
		fireEvent.click(button("Next"));

		await send("Have it run your agent", "Tell my agent in maxhq-sample");
		await says("Your agent has it");
		expect(card()).toHaveTextContent("It did this at once");
		const asks = await lit("Your agent has it", "answer");
		expect(asks).toHaveTextContent("Made with MaxHQ");
		// The dispatcher's panel would lie over it.
		expect(within(box).queryByText("The heading says Welcome now.")).toBeNull();
		fireEvent.click(button("Next"));

		await send("Have it plan ahead", "Every Monday at 9:00");
		await says("It's scheduled");
		expect(card()).toHaveTextContent("Check the page for typos, Mon at 09:00");
		expect(tasks()).toHaveLength(1);
		fireEvent.click(button("Next"));

		await says("That's the whole loop");
		expect(card()).toHaveTextContent("scheduled task");
		fireEvent.click(button("Move to Trash"));
		await waitFor(() => expect(screen.queryByRole("region", { name: /^Tour: / })).toBeNull());
		expect(tasks()).toHaveLength(0);
	}, 20_000);

	it("lights up the plan while Act directly is off, and turns a kept task off", async () => {
		const source = await open({ scenario: "first_run" });
		const [settings] = services.view.getState().view.tables.device_settings.values();
		await act(async () => {
			await source.setDeviceSettings({ ...settings!, dispatcher_acts: false });
		});
		await toAgent();
		await toQuick();
		fireEvent.click(button("Show me"));
		await lit("Ask it something", "dispatcher");
		fireEvent.click(button("Next"));
		await lit("Have it run your agent", "dispatcher");
		fireEvent.click(button("Next"));
		await send("Have it plan ahead", "Every Monday at 9:00");
		const plan = await lit("It shows its plan first", "plan");
		seen.add("confirm");
		fireEvent.click(within(plan).getByRole("button", { name: /^Confirm/ }));
		await says("It's scheduled");
		expect(card()).not.toHaveTextContent("It did this at once");
		fireEvent.click(button("Next"));
		await says("That's the whole loop");
		fireEvent.click(button("Keep them"));
		await waitFor(() => expect(tasks()).toMatchObject([{ enabled: false }]));
	}, 20_000);

	it("leaves words of your own in the dispatcher's box alone", async () => {
		await open({ scenario: "first_run" });
		await toAgent();
		await toQuick();
		const { dispatchFlowOf, setDraft } = await import("@maxhq/shared/dispatch/flow");
		const flow = dispatchFlowOf(services.source);
		act(() => setDraft(flow, "My own words"));
		fireEvent.click(button("Show me"));
		await says("Ask it something");
		expect(flow.store.getState().text).toBe("My own words");
	});

	it("leaves an approval without the focus, where Return would allow it", async () => {
		await open({ scenario: "first_run" });
		await toAgent();
		await says("It's working");
		act(() => card().focus());
		await lit("Answer what it asks", "answer");
		expect(card()).toHaveFocus();
	});

	it("takes a Return held on the card once", async () => {
		await open({ scenario: "first_run" });
		await toAgent();
		await toQuick();
		act(() => button("Show me").focus());
		fireEvent.keyDown(button("Show me"), { key: "Enter" });
		fireEvent.click(button("Show me"));
		const box = await lit("Ask it something", "dispatcher");
		const field = within(box).getByRole("textbox", { name: "Ask the dispatcher" });
		await waitFor(() => expect(field).toHaveFocus());
		fireEvent.keyDown(field, { key: "Enter", repeat: true });
		// Nor a quick second one, which was never for the box.
		fireEvent.keyDown(field, { key: "Enter" });
		expect(field.textContent).toMatch(/^What did my agent/);
		await settled();
		fireEvent.keyDown(field, { key: "Enter" });
		await says("That's a small chat");
	});

	it("goes from the first screen to a clean end", async () => {
		const remove = vi.spyOn(sampleFolder, "removeSampleProject");
		await open({ scenario: "first_run" });
		await toAgent();
		await toQuick();
		const yours = () =>
			services.view.getState().view.tables.hidden_projects.get("dev-mac")?.own;
		expect(yours()).toHaveLength(1);
		fireEvent.click(button("Finish here"));
		await says("That's the whole loop");
		fireEvent.click(button("Move to Trash"));
		await waitFor(() => expect(screen.queryByRole("region", { name: /^Tour: / })).toBeNull());
		expect(yours()).toEqual([]);
		expect(remove).toHaveBeenCalledWith("/Users/me/maxhq-sample");
		expect(services.view.getState().view.tables.agent.size).toBe(0);
		expect(tourPrefsOf(services).store.getState()).toMatchObject({
			finished: ["first"],
			sample: null,
		});
		// None of its panes stay, so the first screen is back.
		expect(await screen.findByText("Start your first agent")).toBeInTheDocument();
	});

	it("has a way on when the agent doesn't ask, and leaves nothing running", async () => {
		await open({ scenario: "first_run", samplePlay: "never_asks" });
		await toAgent();
		await says("It didn't ask this time");
		fireEvent.click(button("Next"));
		await lit("See what it changed", "changes");
		fireEvent.click(button("Skip"));
		await says("That's the whole loop");
		fireEvent.click(button("Keep them"));
		await waitFor(() => expect(screen.queryByRole("region", { name: /^Tour: / })).toBeNull());
		const [agent] = services.view.getState().view.tables.agent.values();
		expect(agent?.activity).toEqual({ state: "paused", reason: "by_you" });
	});

	it("says why the agent failed, and starts over", async () => {
		await open({ scenario: "first_run", samplePlay: "fails" });
		await toAgent();
		await says("It stopped");
		expect(card()).toHaveTextContent("exited with status 1");
		fireEvent.click(button("Try again"));
		await lit("Open New agent", "new-agent");
		expect(services.view.getState().view.tables.agent.size).toBe(0);
	});

	it("waits while no agent CLI is ready, and goes on once one is signed in", async () => {
		await open({ scenario: "first_run_signed_out" });
		fireEvent.click(await screen.findByRole("button", { name: "Show me around" }));
		const list = await lit("Get one agent ready", "agent-setup");
		fireEvent.click(within(list).getByRole("button", { name: "Sign in to Codex" }));
		// The CLI's own sign-in runs, and the sample one goes through by itself.
		await waitFor(() => expect(within(list).getByText("Ready")).toBeInTheDocument(), {
			timeout: 8000,
		});
		await says("Make a sample project");
	}, 15_000);

	it("shows what went wrong when the folder can't be made", async () => {
		vi.spyOn(sampleFolder, "makeSampleProject").mockRejectedValue(new Error("No room on disk"));
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await open({ scenario: "first_run" });
		fireEvent.click(await screen.findByRole("button", { name: "Show me around" }));
		fireEvent.click(button("Make it"));
		expect(await within(card()).findByRole("alert")).toHaveTextContent("No room on disk");
		expect(button("Make it")).toBeEnabled();
	});

	it("gives you back the New agent draft you had", async () => {
		await open({ scenario: "first_run" });
		const { emptyChoices } = await import("@maxhq/shared/new-agent/spec");
		const mine = { project: null, choices: { ...emptyChoices(), first: "My own words" } };
		draftsOf(services).setState({ draft: mine });
		await toAgent();
		act(() => void toursOf(services).act("finish"));
		await says("That's the whole loop");
		fireEvent.click(button("Keep them"));
		await waitFor(() => expect(draftsOf(services).getState().draft).toEqual(mine));
	});
});

describe("Show me how", () => {
	it("asks the dispatcher, with requests to pick from", async () => {
		await begin("dispatcher");
		await lit("Say what you want", "dispatcher");
		fireEvent.click(button("Which of my agents need me?"));
		const { dispatchFlowOf } = await import("@maxhq/shared/dispatch/flow");
		expect(dispatchFlowOf(services.source).store.getState().text).toBe(
			"Which of my agents need me?"
		);
	});

	const begin = async (tour: TourId, options?: MockOptions) => {
		await open(options);
		act(() => {
			const link = parseViewLink(`maxhq://tour/${tour}`);
			if (link) openViewLink(services, link);
		});
	};

	const openAgentRow = async (name: RegExp) =>
		fireEvent.click((await screen.findAllByRole("option", { name }))[0]!);

	it("starts an agent", async () => {
		await begin("start-agent");
		fireEvent.click(await lit("Open New agent", "new-agent"));
		await lit("Give it a task", "start-agent");
	});

	it("answers an approval", async () => {
		await begin("answer");
		const list = await lit("Open the one that waits", "needs-you");
		fireEvent.click(within(list).getByRole("button", { name: /^Release checklist/ }));
		const asks = await lit("Read it, then answer", "answer");
		expect(asks).toHaveAttribute("data-waiting-card");
	});

	it("reviews and commits", async () => {
		await open();
		await openAgentRow(/Prepare the launch/);
		await waitFor(() => expect(marked("changes")).not.toHaveLength(0));
		act(() => startTour(services, "commit"));
		fireEvent.click(await lit("Open its changes", "changes"));
		fireEvent.click(await lit("Read them, then press Commit", "commit"));
		await lit("Pick the files and say what changed", "commit-form");
	});

	it("changes a model", async () => {
		await open();
		await openAgentRow(/Release checklist/);
		await waitFor(() => expect(marked("model")).not.toHaveLength(0));
		act(() => startTour(services, "model"));
		fireEvent.click(await lit("Open the list of models", "model"));
		await lit("Pick one", "model-menu");
	});

	it("connects a device", async () => {
		await begin("device");
		fireEvent.click(await lit("Press Add device", "add-device"));
		await lit("Pick the device", "add-device-form");
	});

	it("pairs a phone", async () => {
		await begin("phone");
		fireEvent.click(await lit("Show the code", "pair-phone"));
		await lit("Scan it with the phone", "pair-code");
	});

	it("schedules a task", async () => {
		await begin("task");
		fireEvent.click(await lit("Press New task", "new-task"));
		await lit("Say what and when", "task-form");
	});

	it("says what's missing when there's nothing to show it on", async () => {
		await begin("answer", { scenario: "first_run" });
		await says("Nothing to show it on yet");
		expect(card()).toHaveTextContent("No agent waits for an answer now.");
		fireEvent.click(button("OK"));
		await waitFor(() => expect(screen.queryByRole("region", { name: /^Tour: / })).toBeNull());
	});
});

describe("a tour in the window", () => {
	it("brings back a control that went out of sight", async () => {
		await open({ scenario: "first_run" });
		act(() => startTour(services, "start-agent"));
		await lit("Open New agent", "new-agent");
		act(() => services.ui.getState().setMode("devices"));
		fireEvent.click(await within(card()).findByRole("button", { name: "Take me there" }));
		await lit("Open New agent", "new-agent");
	});

	it("keeps a quick second Return from the control it gives the focus", async () => {
		await open({ scenario: "first_run" });
		act(() => (document.activeElement as HTMLElement | null)?.blur());
		act(() => startTour(services, "start-agent"));
		const control = await lit("Open New agent", "new-agent");
		await waitFor(() => expect(control).toHaveFocus());
		// Not prevented, the key would press the button.
		expect(fireEvent.keyDown(control, { key: "Enter" })).toBe(false);
		await settled();
		expect(fireEvent.keyDown(control, { key: "Enter" })).toBe(true);
	});

	it("is a stop for F6, and Esc goes back to the control", async () => {
		await open({ scenario: "first_run" });
		act(() => startTour(services, "start-agent"));
		const control = await lit("Open New agent", "new-agent");
		control.focus();
		// Back from the sidebar comes the header, and before that the card.
		act(() => goToPart(services, -1));
		act(() => goToPart(services, -1));
		expect(card()).toHaveFocus();
		fireEvent.keyDown(card(), { key: "Escape" });
		expect(control).toHaveFocus();
	});

	it("tells someone who had agents already in one line, until it's closed", async () => {
		await open();
		const line = "New: MaxHQ can show you how things work";
		expect(await screen.findByRole("button", { name: line })).toBeInTheDocument();
		expect(screen.queryByRole("region", { name: /^Tour: / })).toBeNull();
		fireEvent.click(
			within(screen.getByRole("button", { name: line }).parentElement!).getByRole("button", {
				name: "Dismiss",
			})
		);
		expect(screen.queryByRole("button", { name: line })).toBeNull();
	});

	it("starts again from Settings, which also turns the line off", async () => {
		await open();
		act(() => openSettings(services, { kind: "page", at: "tour" }));
		const section = await screen.findByRole("region", { name: "Tour and help" });
		fireEvent.click(within(section).getByRole("switch", { name: "Offer to show me how" }));
		expect(tourPrefsOf(services).store.getState().offers).toBe(false);
		fireEvent.click(within(section).getByRole("button", { name: "Start the tour" }));
		await says("Make a sample project");
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
	});
});

// Last, over what the tests before it saw.
it("found every control a tour can light up", () => {
	expect([...seen].sort()).toEqual([...TOUR_MARKS].sort());
});
