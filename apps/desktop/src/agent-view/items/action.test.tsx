// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { installBrowserFakes } from "@/composer/testing";
import { mockSource } from "@/data/mock-source";
import { goTo } from "@/test/keys";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import type {
	ActionAsk,
	ActionChange,
	ActionClock,
	ActionEnd,
	AttentionAnswer,
	AttentionId,
	TimelineItem,
} from "@maxhq/shared/bindings";
import type { ActionResult, DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { formatClock } from "@maxhq/shared/status/format";
import { MIN, NOW } from "@maxhq/shared/test/build";
import { timelineItem } from "@maxhq/shared/timeline/build";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { ActionCard } from "./action";

beforeAll(installBrowserFakes);
afterEach(() => {
	cleanup();
	clearKept();
});

const DONE: ActionResult = { status: "ok", data: { status: "done" } };
const HOUR = 60 * MIN;

const ASK: ActionAsk = {
	title: "Plug your iPhone into this Mac",
	why: "The build installs on a real phone.",
	steps: "1. Unlock it.\n2. Tap **Trust**.",
	need: "required",
	device: "dev-elsewhere",
	device_name: "build-box",
};

type Card = {
	ask?: Partial<ActionAsk>;
	clock?: Partial<ActionClock>;
	end?: ActionEnd;
	checking?: Extract<TimelineItem, { kind: "action" }>["checking"];
	asked?: number;
};

const card = ({ ask = {}, clock = {}, end, checking, asked = 4 * MIN }: Card = {}) =>
	timelineItem(
		{
			kind: "action",
			attention: "act-1",
			ask: { ...ASK, ...ask },
			clock: { alerted_at: NOW - asked, ...clock },
			checking,
			end,
		},
		{
			id: "maxhq-action-act-1",
			status: end ? "completed" : "waiting",
			started_at: NOW - asked,
			completed_at: end?.at ?? null,
		}
	) as Extract<TimelineItem, { kind: "action" }>;

const show = (item: Extract<TimelineItem, { kind: "action" }>, answered: ActionResult = DONE) => {
	const answer = vi.fn<
		(attention: AttentionId, answer: AttentionAnswer) => Promise<ActionResult>
	>(async () => answered);
	const actionLater = vi.fn<(event: AttentionId, change: ActionChange) => Promise<ActionResult>>(
		async () => DONE
	);
	const source: DataSource = { ...mockSource({ now: () => NOW, tick: false }), actionLater };
	const row: RowContext = {
		agent: "a1",
		vendor: "claude",
		timeline: createTimelineStore(),
		readOnly: false,
		remote: false,
		answer,
		subAgentsShown: false,
		toggleSubAgents: () => {},
	};
	const tree = (next: Extract<TimelineItem, { kind: "action" }>) => (
		<ServicesProvider source={source}>
			<FixedNow value={NOW}>
				<RowProvider value={row}>
					<ActionCard item={next} />
				</RowProvider>
			</FixedNow>
		</ServicesProvider>
	);
	const view = render(tree(item));
	return { answer, actionLater, rerender: (next: typeof item) => view.rerender(tree(next)) };
};

const cardRegion = () => screen.getByRole("region", { name: "Action for you" });

describe("an action's card", () => {
	it("says what to do, why, the steps and the machine, with a required action's buttons", () => {
		show(card());
		const region = cardRegion();
		expect(within(region).getByText("Plug your iPhone into this Mac")).toBeInTheDocument();
		expect(within(region).getByText("Required")).toBeInTheDocument();
		expect(within(region).getByText("On build-box")).toBeInTheDocument();
		expect(
			within(region).getByText("The build installs on a real phone.").parentElement
		).toHaveTextContent("Why: The build installs on a real phone.");
		expect(within(region).getByText("Trust")).toBeInTheDocument();
		for (const name of [/^Done/, /^Can't do this/, /^Later/, /^Dismiss/, /^Add a note/])
			expect(within(region).getByRole("button", { name })).toBeInTheDocument();
		expect(within(region).queryByRole("button", { name: /fallback/ })).toBeNull();
		expect(within(region).getByText("Esc dismisses")).toBeInTheDocument();
	});

	it("leaves the machine out when it's this Mac", () => {
		const { rerender } = show(card());
		expect(screen.getByText("On build-box")).toBeInTheDocument();
		// The mock's own Mac is the local device.
		rerender(card({ ask: { device: "dev-mac", device_name: "Mac" } }));
		return waitFor(() => expect(screen.queryByText(/^On /)).toBeNull());
	});

	it("sends Done with a note from Add a note", async () => {
		const { answer } = show(card());
		goTo(cardRegion());
		fireEvent.click(screen.getByRole("button", { name: /^Add a note/ }));
		const note = screen.getByRole("textbox", { name: "Note for the agent" });
		fireEvent.change(note, { target: { value: "It's the work phone" } });
		fireEvent.keyDown(note, { key: "Enter" });
		await waitFor(() =>
			expect(answer).toHaveBeenCalledWith("act-1", {
				type: "action",
				reply: { did: "done", note: "It's the work phone" },
			})
		);
	});

	it("asks why before it says you can't", async () => {
		const { answer } = show(card());
		fireEvent.click(screen.getByRole("button", { name: /^Can't do this/ }));
		const send = screen.getByRole("button", { name: /^Tell the agent/ });
		expect(send).toBeDisabled();
		fireEvent.change(screen.getByRole("textbox", { name: "Why you can't" }), {
			target: { value: "No cable here" },
		});
		fireEvent.click(send);
		await waitFor(() =>
			expect(answer).toHaveBeenCalledWith("act-1", {
				type: "action",
				reply: { did: "cant", reason: "No cable here" },
			})
		);
	});

	it("dismisses a required action with Esc on the card, and Enter is Done", async () => {
		const { answer } = show(card());
		goTo(cardRegion());
		fireEvent.keyDown(cardRegion(), { key: "Enter" });
		await waitFor(() =>
			expect(answer).toHaveBeenCalledWith("act-1", { type: "action", reply: { did: "done" } })
		);
		fireEvent.keyDown(cardRegion(), { key: "Escape" });
		await waitFor(() => expect(answer).toHaveBeenLastCalledWith("act-1", { type: "dismiss" }));
	});

	it("puts it off with Later, and brings it back", async () => {
		const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
		try {
			const { actionLater, rerender } = show(card());
			fireEvent.click(screen.getByRole("button", { name: /^Later/ }));
			const menu = await screen.findByRole("menu");
			expect(
				within(menu)
					.getAllByRole("menuitem")
					.map((item) => item.textContent)
			).toEqual(["15 minutes", "1 hour", "3 hours", "Tomorrow at 9:00"]);
			fireEvent.click(within(menu).getByRole("menuitem", { name: "1 hour" }));
			await waitFor(() =>
				expect(actionLater).toHaveBeenCalledWith("act-1", {
					change: "later",
					until: NOW + HOUR,
				})
			);
			rerender(card({ clock: { later_until: NOW + HOUR } }));
			expect(
				screen.getByText(`Put off until ${formatClock(NOW + HOUR)}`)
			).toBeInTheDocument();
			fireEvent.click(screen.getByRole("button", { name: "Bring it back" }));
			await waitFor(() =>
				expect(actionLater).toHaveBeenLastCalledWith("act-1", { change: "back" })
			);
		} finally {
			now.mockRestore();
		}
	});

	it("checks a typed value as you type and sends it", async () => {
		const { answer } = show(
			card({
				ask: {
					value: { label: "Printer IP address", kind: "ip", placeholder: "192.168.1.20" },
				},
			})
		);
		const send = screen.getByRole("button", { name: /^Send/ });
		expect(send).toBeDisabled();
		const field = screen.getByRole("textbox", { name: "Printer IP address" });
		fireEvent.change(field, { target: { value: "10.0.0" } });
		expect(screen.getByText(/That isn't an IP address/)).toBeInTheDocument();
		expect(send).toBeDisabled();
		fireEvent.change(field, { target: { value: "10.0.0.7" } });
		expect(screen.getByText("An IP address")).toBeInTheDocument();
		expect(send).toBeEnabled();
		fireEvent.click(send);
		await waitFor(() =>
			expect(answer).toHaveBeenCalledWith("act-1", {
				type: "action",
				reply: { did: "done", value: "10.0.0.7" },
			})
		);
	});

	it("takes a secret in a password field, which empties as it goes", async () => {
		const { answer } = show(
			card({ ask: { value: { label: "Signing password", kind: "secret" } } })
		);
		const field = screen.getByLabelText("Signing password");
		expect(field).toHaveAttribute("type", "password");
		expect(screen.getByText(/The agent asked for this, not MaxHQ\./)).toBeInTheDocument();
		fireEvent.change(field, { target: { value: "hunter2" } });
		fireEvent.click(screen.getByRole("button", { name: /^Send/ }));
		await waitFor(() =>
			expect(answer).toHaveBeenCalledWith("act-1", {
				type: "action",
				reply: { did: "done", value: "hunter2" },
			})
		);
		expect(field).toHaveValue("");
	});

	it("counts an optional action down and offers its fallback and Wait for me", async () => {
		const { answer, actionLater } = show(
			card({
				ask: { need: "optional", fallback: "use the emulator" },
				clock: { fallback_at: NOW + 18 * MIN },
				asked: 12 * MIN,
			})
		);
		expect(
			screen.getByText("Optional, in 18m Claude will use the emulator")
		).toBeInTheDocument();
		expect(screen.getByText("Claude asked 12m ago")).toBeInTheDocument();
		expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "40");
		expect(screen.queryByRole("button", { name: /^Can't do this/ })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Dismiss/ })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Wait for me" }));
		await waitFor(() =>
			expect(actionLater).toHaveBeenCalledWith("act-1", { change: "wait_for_me" })
		);
		// Esc on an optional card takes the fallback, since its agent waits on that.
		goTo(cardRegion());
		fireEvent.keyDown(cardRegion(), { key: "Escape" });
		await waitFor(() =>
			expect(answer).toHaveBeenCalledWith("act-1", {
				type: "action",
				reply: { did: "fallback" },
			})
		);
	});

	it("says what MaxHQ watches for, or that it can't look", () => {
		const { rerender } = show(
			card({
				ask: { check: { check: "usb_device", platform: "ios" } },
				checking: { state: "watching" },
			})
		);
		expect(screen.getByText("MaxHQ is watching for an iPhone on USB")).toBeInTheDocument();
		rerender(
			card({
				ask: { check: { check: "usb_device", platform: "ios" } },
				checking: { state: "unavailable", why: "Can't reach build-box right now" },
			})
		);
		expect(
			screen.getByText("Can't reach build-box right now. Press Done when it's done.")
		).toBeInTheDocument();
	});

	it("says when it reminded you and when the next one goes", () => {
		show(card({ clock: { reminded_at: NOW - 90 * MIN }, asked: 2 * HOUR }));
		expect(screen.getByText("Reminded you 1h ago. Next reminder in 2h.")).toBeInTheDocument();
	});

	it("says another device answered first, once the action's end arrives", async () => {
		const late: ActionResult = {
			status: "ok",
			data: { status: "refused", reason: "Someone else answered first" },
		};
		const { rerender } = show(card(), late);
		fireEvent.click(screen.getByRole("button", { name: /^Done/ }));
		expect(await screen.findByText("Already answered.")).toBeInTheDocument();
		rerender(card({ end: { state: "done", at: NOW - 2 * MIN, by: "client-phone" } }));
		expect(screen.getByText("Done on another device, 2 min ago")).toBeInTheDocument();
	});
});

describe("an ended action's card", () => {
	const ended = (end: Partial<ActionEnd> & Pick<ActionEnd, "state">) =>
		card({ end: { at: NOW - 3 * MIN, ...end } });

	it("folds to one line for each way it ends", () => {
		const { rerender } = show(ended({ state: "done", saw: "an iPhone 16 Pro on USB" }));
		expect(screen.getByText("Done: Plug your iPhone into this Mac")).toBeInTheDocument();
		expect(screen.getByText(/MaxHQ saw an iPhone 16 Pro on USB/)).toBeInTheDocument();
		expect(screen.getByText(formatClock(NOW - 3 * MIN))).toBeInTheDocument();
		expect(screen.queryByRole("button")).toBeNull();

		rerender(ended({ state: "cant", note: "No cable here" }));
		expect(
			screen.getByText("Couldn't do it: Plug your iPhone into this Mac")
		).toBeInTheDocument();
		expect(screen.getByText(/“No cable here”/)).toBeInTheDocument();

		rerender(ended({ state: "expired" }));
		expect(
			screen.getByText("Closed after nobody did it: Plug your iPhone into this Mac")
		).toBeInTheDocument();

		rerender(ended({ state: "withdrawn", reason: "the agent stopped" }));
		expect(screen.getByText("Withdrawn: Plug your iPhone into this Mac")).toBeInTheDocument();
		expect(screen.getByText(/The agent stopped/)).toBeInTheDocument();

		rerender(ended({ state: "done", secret: true }));
		expect(screen.getByText(/Secret sent/)).toBeInTheDocument();
	});

	it("takes Done anyway for a day after it went with the fallback", async () => {
		const { answer, rerender } = show(ended({ state: "fell_back" }));
		expect(
			screen.getByText("Went with the fallback: Plug your iPhone into this Mac")
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Done anyway" }));
		await waitFor(() =>
			expect(answer).toHaveBeenCalledWith("act-1", { type: "action", reply: { did: "done" } })
		);
		act(() => rerender(card({ end: { state: "fell_back", at: NOW - 25 * HOUR } })));
		expect(screen.queryByRole("button", { name: "Done anyway" })).toBeNull();
	});
});
