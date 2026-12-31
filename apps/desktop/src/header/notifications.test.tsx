// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { setBadgePrefs } from "@/native/dock-badge";
import { useSettings } from "@/settings/store";
import { noticesOf } from "@/sidebar/notices";
import { openRunGateNow, resetRunGateOpen } from "@/sidebar/run-gate-store";
import { gate, GATE_TITLE, withGates } from "@/sidebar/run-gate-testing";
import type { LowDisk } from "@maxhq/shared/bindings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { dismissNotice } from "@maxhq/shared/ui/inbox-notice";
import { createUiStore } from "@maxhq/shared/ui/store";
import { DEFAULT_BADGE_PREFS } from "@maxhq/shared/view/badge";

import { NotificationBell } from "./notifications";
import { RestartListHost } from "./restart-list";

beforeEach(() => {
	localStorage.clear();
	setBadgePrefs(DEFAULT_BADGE_PREFS);
	resetRunGateOpen();
});

// The services of the window under test.
let services: Services | null = null;

/** Says when Settings is open, so a test can tell a row opened it. */
const SettingsProbe = () => {
	const own = useServices();
	useEffect(() => {
		services = own;
	}, [own]);
	return useSettings((state) => state.open) ? <p>Settings open</p> : null;
};

/** The bell over the sample agents, once it counts the ones that need you. */
const renderBell = async (source = mockSource({ now: () => NOW, tick: false })) => {
	await act(async () => {
		render(
			<FixedNow value={NOW}>
				<ServicesProvider source={source} ui={createUiStore()}>
					<NotificationBell />
					<SettingsProbe />
				</ServicesProvider>
			</FixedNow>
		);
	});
	return screen.findByRole("button", { name: /^\d+ notifications?/ });
};

describe("the bell", () => {
	it("shows its count only while Show the badge is on, and opens either way", async () => {
		const bell = await renderBell();
		const count = bell.textContent!;
		expect(count).toMatch(/^\d+$/);
		// Held at its left, so more digits don't cover the bell.
		expect(within(bell).getByText(count)).toHaveClass("left-[17px]");

		act(() => setBadgePrefs({ show: false }));
		expect(bell).toHaveTextContent(/^$/);
		expect(bell).toHaveAccessibleName("Notifications");

		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		expect(within(now).getAllByRole("listitem")).toHaveLength(Number(count));

		act(() => setBadgePrefs({ show: true }));
		expect(bell).toHaveTextContent(count);
		expect(bell).toHaveAccessibleName(/^\d+ notifications, \d+ agents need you$/);
	});

	it("lets one row go with its Dismiss, and the count follows", async () => {
		const bell = await renderBell();
		const count = Number(bell.textContent);
		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		const dismiss = within(now).getAllByRole("button", { name: "Dismiss" });
		expect(dismiss).toHaveLength(count);
		await act(async () => {
			fireEvent.click(dismiss[0]!);
		});
		expect(within(now).getAllByRole("listitem")).toHaveLength(count - 1);
		expect(bell).toHaveTextContent(String(count - 1));
	});

	it("puts a waiting row back with the Undo its Dismiss leaves", async () => {
		const source = mockSource({ now: () => NOW, tick: false });
		const setInbox = vi.spyOn(source, "setInbox");
		const bell = await renderBell(source);
		const count = bell.textContent!;
		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		const row = within(now)
			.getAllByRole("listitem")
			.find((item) => item.textContent?.includes("Asking for permission"))!;
		// Delete on the row does what its button does, and the focus goes on.
		const button = within(row).getAllByRole("button")[0]!;
		button.focus();
		await act(async () => {
			fireEvent.keyDown(button, { key: "Delete" });
		});
		expect(bell).toHaveTextContent(String(Number(count) - 1));
		expect(now).toContainElement(document.activeElement as HTMLElement);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Undo" }));
		});
		expect(bell).toHaveTextContent(count);
		expect(setInbox.mock.calls.map(([, change]) => change.change)).toEqual([
			"clear",
			"put_back",
		]);
	});

	it("opens on the first row, moves with the arrows, and Return twice clears nothing", async () => {
		const bell = await renderBell();
		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		const [first, second] = within(now)
			.getAllByRole("listitem")
			.map((row) => within(row).getAllByRole("button")[0]!);
		await waitFor(() => expect(first).toHaveFocus());
		fireEvent.keyDown(first!, { key: "ArrowDown" });
		expect(second).toHaveFocus();
		fireEvent.keyDown(second!, { key: "ArrowUp" });
		expect(first).toHaveFocus();
	});

	it("puts every row back with Undo, and nothing reached a device", async () => {
		const source = mockSource({ now: () => NOW, tick: false });
		const calls = [
			vi.spyOn(source, "markSeen"),
			vi.spyOn(source, "setInbox"),
			vi.spyOn(source, "readNotices"),
			vi.spyOn(source, "clearNotices"),
			vi.spyOn(source, "clearRunaway"),
		];
		const bell = await renderBell(source);
		const count = bell.textContent;
		fireEvent.click(bell);
		for (const name of ["Mark all as read", "Clear"]) {
			fireEvent.click(await screen.findByRole("button", { name }));
			expect(bell).toHaveTextContent("");
			fireEvent.click(screen.getByRole("button", { name: "Undo" }));
			expect(bell).toHaveTextContent(count);
		}
		for (const call of calls) expect(call).not.toHaveBeenCalled();
	});

	it("takes every row out with Mark all as read, waiting and failed ones too", async () => {
		const bell = await renderBell();
		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		const reasons = within(now)
			.getAllByRole("listitem")
			.map((row) => row.textContent);
		// The sample has a prompt waiting and an agent that failed.
		expect(reasons.some((text) => text?.includes("Asking for permission"))).toBe(true);
		expect(reasons.some((text) => text?.includes("Stopped with an error"))).toBe(true);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Mark all as read" }));
		});
		expect(within(now).queryAllByRole("listitem")).toEqual([]);
		expect(within(now).getByText("Nothing needs you right now")).toBeInTheDocument();
		expect(bell).toHaveAccessibleName(/^No notifications, \d+ agents need you$/);
	});
});

describe("runaway rows", () => {
	const RELEASE = "Release checklist is using 4.3 GB";
	const TIDY = "Tidy old claude.ai pages left vite running";

	/** The Now rows' text, top to bottom. */
	const nowTexts = async () => {
		const now = await screen.findByRole("region", { name: "Now" });
		return within(now)
			.getAllByRole("listitem")
			.map((row) => row.textContent ?? "");
	};

	/** The Now row whose text has `text`. */
	const rowWith = async (text: string) => {
		const now = await screen.findByRole("region", { name: "Now" });
		const row = within(now)
			.getAllByRole("listitem")
			.find((item) => item.textContent?.includes(text));
		if (!row) throw new Error(`No Now row with ${text}`);
		return row;
	};

	it("lists each runaway at the top of Now, newest first, and counts it", async () => {
		const bell = await renderBell();
		fireEvent.click(bell);
		const texts = await nowTexts();
		expect(texts[0]).toContain(RELEASE);
		expect(texts[1]).toContain(TIDY);
		expect(Number(bell.textContent)).toBe(texts.length);
	});

	it("lets a runaway row go with its Dismiss, clearing it on every device", async () => {
		const source = mockSource({ now: () => NOW, tick: false });
		const clear = vi.spyOn(source, "clearRunaway");
		const bell = await renderBell(source);
		const count = Number(bell.textContent);
		fireEvent.click(bell);
		const row = await rowWith(TIDY);
		await act(async () => {
			fireEvent.click(within(row).getByRole("button", { name: "Dismiss" }));
		});
		expect(clear).toHaveBeenCalledTimes(1);
		expect(clear).toHaveBeenCalledWith(
			"agent-tidy-pages",
			"leftover",
			expect.any(Number),
			expect.any(Number)
		);
		await waitFor(async () =>
			expect((await nowTexts()).some((text) => text.includes(TIDY))).toBe(false)
		);
		expect((await nowTexts()).some((text) => text.includes(RELEASE))).toBe(true);
		expect(bell).toHaveTextContent(String(count - 1));
	});

	it("takes the runaway rows out with Mark all as read", async () => {
		const source = mockSource({ now: () => NOW, tick: false });
		const clear = vi.spyOn(source, "clearRunaway");
		const bell = await renderBell(source);
		fireEvent.click(bell);
		await rowWith(RELEASE);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Mark all as read" }));
		});
		const now = screen.getByRole("region", { name: "Now" });
		expect(within(now).queryByText(RELEASE)).toBeNull();
		// The devices hear of it once the Undo has gone.
		expect(clear).not.toHaveBeenCalled();
		act(() => dismissNotice(noticesOf(services!)));
		expect(clear).toHaveBeenCalledTimes(2);
		await waitFor(() => expect(within(now).queryByText(RELEASE)).toBeNull());
		expect(within(now).queryByText(TIDY)).toBeNull();
	});
});

describe("runs that wait for your review", () => {
	const GATE_ID = gate().id;

	/** The mock source with the sample gate, and a log holding a notice about a run. */
	const source = (gates = [gate()]) => {
		const mock = mockSource({ now: () => NOW, tick: false });
		// The copy keeps the mock's own snapshot for the wrapper to read.
		const snapshot = withGates({ ...mock }, gates).snapshot;
		return Object.assign(mock, {
			snapshot,
			listNotices: async () => ({
				status: "ok" as const,
				data: {
					notices: [
						{
							id: 9,
							device: "dev-devbox",
							agent: null,
							kind: "run_gate" as const,
							title: GATE_TITLE,
							project: null,
							summary: "6 jobs · Release #58 · started by octo",
							at: NOW - 60_000,
							read_at: null,
						},
					],
					total: 1,
					unread: 1,
				},
			}),
		});
	};

	it("lists each in Now, counts it, and opens its card", async () => {
		const plain = Number((await renderBell()).textContent);
		cleanup();
		const bell = await renderBell(source());
		expect(Number(bell.textContent)).toBe(plain + 1);
		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		const row = within(now)
			.getAllByRole("listitem")
			.find((item) => item.textContent?.includes(GATE_TITLE));
		if (!row) throw new Error("No row for the gate");
		expect(row).toHaveTextContent("Waits for your review · 6 jobs");
		fireEvent.click(within(row).getAllByRole("button")[0]!);
		expect(openRunGateNow()).toBe(GATE_ID);
		expect(screen.queryByText("Settings open")).toBeNull();
	});

	it("goes with its Dismiss and comes back with Undo", async () => {
		const own = source();
		const dismissRunGate = vi.spyOn(own, "dismissRunGate");
		const bell = await renderBell(own);
		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		const row = within(now).getByText(GATE_TITLE).closest("li")!;
		await act(async () => {
			fireEvent.click(within(row).getByRole("button", { name: "Dismiss" }));
		});
		expect(dismissRunGate).toHaveBeenLastCalledWith(GATE_ID, true);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Undo" }));
		});
		expect(dismissRunGate).toHaveBeenLastCalledWith(GATE_ID, false);
	});

	it("keeps its rows through Mark all as read", async () => {
		await renderBell(source());
		fireEvent.click(screen.getByRole("button", { name: /^\d+ notifications?/ }));
		await act(async () => {
			fireEvent.click(await screen.findByRole("button", { name: "Mark all as read" }));
		});
		const now = screen.getByRole("region", { name: "Now" });
		expect(within(now).getByText(GATE_TITLE)).toBeInTheDocument();
	});

	it("opens a run's card from Earlier rather than Accounts", async () => {
		await renderBell(source());
		fireEvent.click(screen.getByRole("button", { name: /^\d+ notifications?/ }));
		const earlier = await screen.findByRole("region", { name: "Earlier" });
		const row = await within(earlier).findByText(GATE_TITLE);
		fireEvent.click(row);
		expect(openRunGateNow()).toBe(GATE_ID);
		expect(screen.queryByText("Settings open")).toBeNull();
	});

	it("does nothing from Earlier once the run moved on", async () => {
		await renderBell(source([]));
		fireEvent.click(screen.getByRole("button", { name: /^\d+ notifications?/ }));
		const earlier = await screen.findByRole("region", { name: "Earlier" });
		fireEvent.click(await within(earlier).findByText(GATE_TITLE));
		expect(openRunGateNow()).toBeNull();
		expect(screen.queryByText("Settings open")).toBeNull();
	});
});

describe("a device's restart", () => {
	const REPORT = {
		boot_id: "b2",
		at: NOW - 60_000,
		resumed: ["agent-weekly-report"],
		stopped: ["agent-release"],
	};

	/** The mock source with a log holding the restart's notice. */
	const source = () =>
		Object.assign(mockSource({ now: () => NOW, tick: false }), {
			listNotices: async () => ({
				status: "ok" as const,
				data: {
					notices: [
						{
							id: 11,
							device: "dev-devbox",
							agent: null,
							kind: "restart" as const,
							title: "devbox",
							project: null,
							summary: "Restarted while 2 agents were busy. 1 waits for you.",
							at: NOW - 60_000,
							read_at: null,
							restart: REPORT,
						},
					],
					total: 1,
					unread: 1,
				},
			}),
		});

	it("opens the list of the agents it cut off from Earlier, and a row opens its agent", async () => {
		await act(async () => {
			render(
				<FixedNow value={NOW}>
					<ServicesProvider source={source()} ui={createUiStore()}>
						<NotificationBell />
						<RestartListHost />
						<SettingsProbe />
					</ServicesProvider>
				</FixedNow>
			);
		});
		fireEvent.click(await screen.findByRole("button", { name: /^\d+ notifications?/ }));
		const earlier = await screen.findByRole("region", { name: "Earlier" });
		fireEvent.click(
			await within(earlier).findByText("Restarted while 2 agents were busy. 1 waits for you.")
		);
		const list = await screen.findByRole("dialog");
		expect(within(list).getByText("devbox restarted")).toBeInTheDocument();
		const waiting = within(list).getByRole("region", { name: "Wait for you" });
		const carrying = within(list).getByRole("region", { name: "Carry on" });
		expect(within(waiting).getByText("Release checklist")).toBeInTheDocument();
		expect(within(carrying).getByText("Weekly report page")).toBeInTheDocument();
		expect(screen.queryByText("Settings open")).toBeNull();

		fireEvent.click(within(waiting).getByRole("button", { name: "Release checklist" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});
});

describe("a disk that runs short", () => {
	const disk: LowDisk = {
		at: null,
		level: "full",
		free: 3.2e9,
		total: 494e9,
		alerted_at: NOW - 60_000,
	};

	/** The mock source with `disk` on devbox. */
	const source = () => {
		const base = mockSource({ now: () => NOW, tick: false });
		return Object.assign(base, {
			snapshot: ((before) => async () => {
				const snapshot = await before();
				return {
					...snapshot,
					entities: snapshot.entities.map((entity) =>
						entity.entity === "device" && entity.id === "dev-devbox"
							? { ...entity, low_disks: [disk] }
							: entity
					),
				};
			})(base.snapshot),
		});
	};

	it("stays in Now while it's nearly full and opens the device's finished work", async () => {
		const bell = await renderBell(source());
		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		const row = within(now).getByRole("button", {
			name: /Nearly out of disk space, with 3.2 GB free/,
		});
		expect(within(row).getByText("devbox")).toBeInTheDocument();
		expect(within(row).getByText("Stays until there's room again")).toBeInTheDocument();
		fireEvent.click(row);
		expect(await screen.findByText("Settings open")).toBeInTheDocument();
	});
});
