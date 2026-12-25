// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { ConfirmHost } from "@/components/confirm";
import {
	type AccountId,
	type ActionOutcome,
	CLAUDE_RESETS_SINCE,
	RESET_CREDITS_SINCE,
	type Timestamp,
} from "@maxhq/shared/bindings";
import { mockSource } from "@maxhq/shared/data/mock-source";
import { CLAUDE, CODEX, MAC } from "@maxhq/shared/data/mock-view";
import type { Result } from "@maxhq/shared/data/request-source";
import { usagePlans } from "@maxhq/shared/status/usage-text";
import { MIN, NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { AccountSection, Bar, UsageMeter } from "./usage";

const DAY = 24 * 60 * MIN;

const plans = async () => {
	const view = applySnapshot(await mockSource({ now: () => NOW, tick: false }).snapshot());
	return { view, plans: usagePlans(view) };
};

/** The cells of the "By model" row whose name cell starts with `label`. */
const modelRow = (section: HTMLElement, label: string) => {
	const name = within(section).getAllByTitle(label)[0]!.parentElement!;
	const cells = [...name.parentElement!.children] as HTMLElement[];
	return cells.map((cell) => cell.textContent);
};

describe("AccountSection", () => {
	it("lists each model's window with its percent and reset under the account", async () => {
		const { view, plans: list } = await plans();
		const codex = list.find((p) => p.account.vendor === "codex")!;
		render(<AccountSection plan={codex} view={view} now={NOW} first />);
		const section = screen.getByRole("region", { name: "Codex Pro" });
		expect(within(section).getByText("By model")).toBeTruthy();
		const rows = within(section).getAllByTitle("Codex Mini");
		expect(rows).toHaveLength(2);
		// Codex Mini's 5 hours run out before the account's do, so it shows
		// the account's later reset.
		expect(modelRow(section, "Codex Mini")).toEqual([
			"Codex Mini5h",
			"",
			"100%",
			"resets in 2h, 17:10",
		]);
		const reset = within(section).getAllByText("resets in 2h, 17:10");
		expect(reset.every((cell) => cell.title.includes("17:10"))).toBe(true);
	});

	it("folds a long list to the three fullest with a Show all switch", async () => {
		const { view, plans: list } = await plans();
		const claude = list.find((p) => p.account.vendor === "claude")!;
		const scope = (s: string, percent: number) => ({
			scope: s,
			window_minutes: 10080,
			used_percent: percent,
			resets_at: NOW + 3 * 24 * 60 * MIN,
		});
		const many = {
			...claude,
			account: {
				...claude.account,
				usage: {
					...claude.account.usage!,
					windows: [
						scope("opus", 10),
						scope("sonnet", 80),
						scope("haiku", 30),
						scope("fable", 60),
						scope("codex_mini", 5),
					],
				},
			},
		};
		render(<AccountSection plan={many} view={view} now={NOW} first />);
		const names = () => screen.queryAllByTitle(/^(Opus|Sonnet|Haiku|Fable|Codex Mini)$/);
		expect(names().map((n) => n.textContent)).toEqual(["Sonnet", "Haiku", "Fable"]);
		fireEvent.click(screen.getByRole("button", { name: "Show all" }));
		expect(names()).toHaveLength(5);
		fireEvent.click(screen.getByRole("button", { name: "Show less" }));
		expect(names()).toHaveLength(3);
	});

	it("leaves the models list out when the account has none", async () => {
		const { view, plans: list } = await plans();
		const plan = list.find((p) => p.account.vendor === "claude")!;
		render(
			<AccountSection
				plan={{ ...plan, account: { ...plan.account, usage: null } }}
				view={view}
				now={NOW}
				first
			/>
		);
		expect(screen.queryByText("By model")).toBeNull();
	});
});

/** When each banked reset expires, null for one that never does. */
type Expiry = readonly (Timestamp | null)[];

/**
 * The sample view with the Codex Pro login's resets banked, listed as
 * expiring at `expiry`, and the Mac's maxd at `protocol`.
 */
const banked = async (count: number, protocol: number = RESET_CREDITS_SINCE, expiry?: Expiry) => {
	const snapshot = await mockSource({ now: () => NOW, tick: false }).snapshot();
	const view = applySnapshot({
		...snapshot,
		entities: snapshot.entities.map((e) => {
			if (e.entity === "account" && e.id === CODEX && e.usage) {
				return {
					...e,
					usage: {
						...e.usage,
						reset_credits: count,
						reset_credit_expiry: expiry && [...expiry],
					},
				};
			}
			if (e.entity === "device_link" && e.device === MAC) return { ...e, protocol };
			return e;
		}),
	});
	const account = view.tables.account.get(CODEX)!;
	const plan = usagePlans(view).find((p) => p.account.vendor === "codex")!;
	return { view, plan: { ...plan, account } };
};

type Spend = (account: AccountId) => Promise<Result<ActionOutcome>>;

/** The Codex section in a window whose resets go to `useResetCredit`. */
const renderBanked = async (
	useResetCredit: Spend,
	count = 2,
	protocol?: number,
	expiry?: Expiry
) => {
	const { view, plan } = await banked(count, protocol, expiry);
	const source = { ...mockSource({ now: () => NOW, tick: false }), useResetCredit };
	render(
		<ServicesProvider source={source} ui={createUiStore()}>
			<AccountSection plan={plan} view={view} now={NOW} first />
			<ConfirmHost />
		</ServicesProvider>
	);
	return screen.getByRole("region", { name: "Codex Pro" });
};

const RESET: Result<ActionOutcome> = {
	status: "ok",
	data: { status: "reset_credit", outcome: "reset" },
};

describe("banked resets", () => {
	it("shows how many are banked, and Cancel spends nothing", async () => {
		const spend = vi.fn<Spend>(async () => RESET);
		const section = await renderBanked(spend);
		expect(within(section).getByText("2 resets banked")).toBeInTheDocument();

		fireEvent.click(within(section).getByRole("button", { name: "Use reset" }));
		const dialog = await screen.findByRole("alertdialog");
		expect(within(dialog).getByText("Use a Codex reset?")).toBeInTheDocument();
		expect(
			within(dialog).getByText(
				"This spends 1 of your 2 banked resets and resets this account's Codex limits now. It can't be undone."
			)
		).toBeInTheDocument();
		const cancel = within(dialog).getByRole("button", { name: "Cancel" });
		await waitFor(() => expect(cancel).toHaveFocus());
		fireEvent.click(cancel);
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(spend).not.toHaveBeenCalled();
		expect(within(section).queryByRole("status")).toBeNull();
	});

	it("spends one once you confirm and shows what came of it", async () => {
		const spend = vi.fn<Spend>(async () => RESET);
		const section = await renderBanked(spend);

		fireEvent.click(within(section).getByRole("button", { name: "Use reset" }));
		const dialog = await screen.findByRole("alertdialog");
		fireEvent.click(within(dialog).getByRole("button", { name: "Use reset" }));

		expect(
			await within(section).findByText(
				"Reset used. This account's Codex limits start over now."
			)
		).toBeInTheDocument();
		expect(spend).toHaveBeenCalledTimes(1);
		expect(spend).toHaveBeenCalledWith(CODEX);
	});

	it("can't be pressed again while a spend is out", async () => {
		let answer: (result: Result<ActionOutcome>) => void = () => {};
		const spend = vi.fn<Spend>(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				})
		);
		const section = await renderBanked(spend, 1);

		fireEvent.click(within(section).getByRole("button", { name: "Use reset" }));
		const dialog = await screen.findByRole("alertdialog");
		expect(
			within(dialog).getByText(
				"This spends your only banked reset and resets this account's Codex limits now. It can't be undone."
			)
		).toBeInTheDocument();
		fireEvent.click(within(dialog).getByRole("button", { name: "Use reset" }));

		const running = await within(section).findByRole("button", { name: "Using a reset…" });
		expect(running).toBeDisabled();
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		// A second press asks nothing and sends nothing.
		fireEvent.click(running);
		expect(screen.queryByRole("alertdialog")).toBeNull();

		answer({ status: "ok", data: { status: "reset_credit", outcome: "nothing_to_reset" } });
		expect(
			await within(section).findByText(
				"No limit needs a reset right now, so nothing was spent."
			)
		).toBeInTheDocument();
		expect(spend).toHaveBeenCalledTimes(1);
	});

	it("leaves Use reset out where the device's maxd can't spend one", async () => {
		const section = await renderBanked(vi.fn<Spend>(), 2, RESET_CREDITS_SINCE - 1);
		expect(within(section).getByText("2 resets banked")).toBeInTheDocument();
		expect(within(section).queryByRole("button", { name: "Use reset" })).toBeNull();
	});

	it("says nothing about resets when none are banked", async () => {
		const section = await renderBanked(vi.fn<Spend>(), 0);
		expect(within(section).queryByText(/banked/)).toBeNull();
		expect(within(section).queryByRole("button", { name: "Use reset" })).toBeNull();
	});

	it("says when the next one expires, in the warning tone once it's close", async () => {
		const section = await renderBanked(vi.fn<Spend>(), 2, undefined, [
			NOW + 20 * DAY,
			NOW + 2 * DAY + MIN,
		]);
		const line = within(section).getByText("Next expires in 2 days");
		expect(line).toHaveClass("text-status-busy-text");
	});

	it("says plainly when none of them expire, quietly and without Use reset", async () => {
		const section = await renderBanked(vi.fn<Spend>(), 2, RESET_CREDITS_SINCE - 1, [
			null,
			null,
		]);
		const line = within(section).getByText("None of them expire");
		expect(line).toHaveClass("text-muted-foreground");
		expect(within(section).queryByRole("button", { name: "Use reset" })).toBeNull();
	});

	it("says nothing about expiry until the device lists them", async () => {
		const section = await renderBanked(vi.fn<Spend>(), 2);
		expect(within(section).getByText("2 resets banked")).toBeInTheDocument();
		expect(within(section).queryByText(/expire/i)).toBeNull();
	});
});

describe("UsageMeter", () => {
	it("asks the devices to list the reset expiry dates when it opens", async () => {
		const usageOpened = vi.fn(async () => ({ status: "ok" as const, data: null }));
		const source = { ...mockSource({ now: () => NOW, tick: false }), usageOpened };
		render(
			<ServicesProvider source={source} ui={createUiStore()}>
				<UsageMeter />
			</ServicesProvider>
		);
		expect(usageOpened).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: /^Plan usage/ }));
		await waitFor(() => expect(usageOpened).toHaveBeenCalledTimes(1));
	});
});

const layers = (container: HTMLElement) => ({
	main: container.querySelector<HTMLElement>('[data-layer="main"]'),
	under: container.querySelector<HTMLElement>('[data-layer="under"]'),
});

describe("Bar", () => {
	it("draws the under figure beneath the main fill, both within the track", () => {
		const { container } = render(<Bar percent={40} under={130} full={false} className="h-1" />);
		const { main, under } = layers(container);
		expect(main?.style.width).toBe("40%");
		expect(under?.style.width).toBe("100%");
		expect(under?.compareDocumentPosition(main!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
	});

	it("draws one fill without an under figure", () => {
		const { container } = render(<Bar percent={-5} full={false} className="h-1" />);
		const { main, under } = layers(container);
		expect(main?.style.width).toBe("0%");
		expect(under).toBeNull();
	});

	it("keeps the busy color on both layers when full", () => {
		const { container } = render(<Bar percent={100} under={70} full className="h-1" />);
		const { main, under } = layers(container);
		expect(main?.className).toContain("bg-status-busy");
		expect(under?.className).toContain("bg-status-busy");
	});
});

describe("a Claude plan's resets", () => {
	/** The usage popover on the sample data, opened. `over` changes the Claude login. */
	const open = async (over?: { protocol?: number; used?: number }) => {
		const source = mockSource({ now: () => Date.now(), tick: false });
		const snapshot = await source.snapshot();
		if (over)
			vi.spyOn(source, "snapshot").mockResolvedValue({
				...snapshot,
				entities: snapshot.entities.map((e) => {
					if (e.entity === "device_link" && over.protocol !== undefined)
						return { ...e, protocol: over.protocol };
					if (e.entity === "account" && e.id === CLAUDE && over.used !== undefined)
						return {
							...e,
							usage: {
								...e.usage!,
								windows: e.usage!.windows.map((w) => ({
									...w,
									used_percent: over.used!,
								})),
							},
						};
					return e;
				}),
			});
		// A device takes a moment to answer. A press on a button that's gone
		// before the popover looked at it would count as one outside it.
		const { setDeviceSettings } = source;
		const saved = vi.spyOn(source, "setDeviceSettings").mockImplementation(async (settings) => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			return setDeviceSettings(settings);
		});
		const refreshed = vi.spyOn(source, "refreshUsage");
		render(
			<ServicesProvider source={source} ui={createUiStore()}>
				<UsageMeter />
			</ServicesProvider>
		);
		fireEvent.click(await screen.findByRole("button", { name: /^Plan usage\. Claude/ }));
		const section = await screen.findByRole("region", { name: "Claude Max" });
		const notes = () => saved.mock.calls.map(([settings]) => settings.reset_notes);
		// Each press waits for the last one's focus to settle, as yours would.
		const press = async (name: string | RegExp) =>
			fireEvent.click(await within(section).findByRole("button", { name }));
		return { section, saved, notes, refreshed, press };
	};

	it("always has Use a reset…, which opens Claude's page and says for whom", async () => {
		const { section } = await open();
		const link = within(section).getByRole("link", { name: "Use a reset…" });
		expect(link).toHaveAttribute("href", "https://claude.ai/settings/usage");
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute(
			"title",
			"Opens Claude's Usage page. Sign in there as max@example.com."
		);
		expect(link).not.toHaveClass("bg-primary");
		expect(screen.getAllByRole("link", { name: "Use a reset…" })).toHaveLength(1);
	});

	it("stands out once a limit is nearly used", async () => {
		const { section } = await open({ used: 86 });
		expect(within(section).getByRole("link", { name: "Use a reset…" })).toHaveClass(
			"bg-primary"
		);
	});

	it("notes one in two clicks, and shows it as Codex's line", async () => {
		const { section, notes, press } = await open();
		await press("I have a reset…");
		const tonight = within(section).getByRole("button", { name: "Tonight" });
		expect(tonight).toHaveFocus();
		fireEvent.click(tonight);
		const line = await within(section).findByRole("button", {
			name: /^1 reset, until \w{3} 23:59$/,
		});
		// The choices went with the focus, so the line has it now.
		await waitFor(() => expect(line).toHaveFocus());
		expect(line).toHaveClass("text-status-busy-text");
		expect(line.title).toMatch(/^Your own note, until \w+, \w+ \d+ at 23:59 \S+\./);
		const until = new Date();
		until.setHours(23, 59, 0, 0);
		expect(notes()).toEqual([[{ account: CLAUDE, count: 1, expires_at: until.getTime() }]]);
		expect(within(section).queryByRole("button", { name: "I have a reset…" })).toBeNull();
		expect(within(section).getByRole("link", { name: "Use a reset…" })).toBeInTheDocument();
	});

	it("takes a date you pick, then changes and removes the note", async () => {
		const { section, notes, press } = await open();
		// The device shows the note a moment before it answers the save, which
		// closes the form.
		const saved = () =>
			waitFor(() => expect(within(section).queryByRole("form")).not.toBeInTheDocument());
		await press("I have a reset…");
		await press("Pick a date…");
		const year = new Date().getFullYear() + 1;
		fireEvent.change(within(section).getByLabelText("Until"), {
			target: { value: `${year}-01-09` },
		});
		fireEvent.change(within(section).getByLabelText("Time"), { target: { value: "08:30" } });
		fireEvent.change(within(section).getByLabelText("Resets"), { target: { value: "2" } });
		expect(within(section).getByText(/^\w+, January 9 at 08:30 \S+$/)).toBeInTheDocument();
		await press("Save");
		await saved();
		const until = new Date(year, 0, 9, 8, 30).getTime();
		expect(notes().at(-1)).toEqual([{ account: CLAUDE, count: 2, expires_at: until }]);

		await press(/^2 resets, until /);
		expect(within(section).getByLabelText("Resets")).toHaveValue(2);
		fireEvent.change(within(section).getByLabelText("Until"), { target: { value: "" } });
		expect(within(section).getByText("No end date")).toBeInTheDocument();
		await press("Save");
		await saved();
		await press("2 resets");
		await press("Remove");
		await saved();
		expect(
			within(section).getByRole("button", { name: "I have a reset…" })
		).toBeInTheDocument();
		expect(notes().at(-1)).toEqual([]);
	});

	it("refuses a time that's past", async () => {
		const { section, saved, press } = await open();
		await press("I have a reset…");
		await press("Pick a date…");
		fireEvent.change(within(section).getByLabelText("Until"), {
			target: { value: "2020-01-09" },
		});
		fireEvent.submit(within(section).getByRole("form", { name: "Your resets" }));
		expect(within(section).getByRole("alert")).toHaveTextContent(
			"Choose a valid date and time in the future."
		);
		expect(saved).not.toHaveBeenCalled();
	});

	it("says why a device that's too old can't keep a note", async () => {
		const { section } = await open({ protocol: CLAUDE_RESETS_SINCE - 1 });
		const button = within(section).getByRole("button", { name: "I have a reset…" });
		expect(button).toBeDisabled();
		expect(button.title).toMatch(/^Update maxd on .+ to note a reset\.$/);
		expect(within(section).getByRole("link", { name: "Use a reset…" })).toBeInTheDocument();
	});

	it("checks the usage once the window has the focus again after the page", async () => {
		const { section, refreshed } = await open();
		fireEvent.focus(window);
		expect(refreshed).not.toHaveBeenCalled();
		const link = within(section).getByRole("link", { name: "Use a reset…" });
		// jsdom opens no pages.
		link.addEventListener("click", (e) => e.preventDefault());
		fireEvent.click(link);
		fireEvent.focus(window);
		expect(refreshed).toHaveBeenCalledWith(CLAUDE);
	});

	it("asks once after a refill whether that used the noted reset", async () => {
		const source = mockSource({ now: () => NOW, tick: false });
		const snapshot = await source.snapshot();
		const view = applySnapshot({
			...snapshot,
			entities: snapshot.entities.map((e) =>
				e.entity === "device_settings" && e.device === MAC
					? {
							...e,
							reset_notes: [
								{
									account: CLAUDE,
									count: 2,
									expires_at: NOW + 9 * DAY,
									refilled_at: NOW - 3 * MIN,
								},
							],
						}
					: e
			),
		});
		const saved = vi.spyOn(source, "setDeviceSettings");
		const plan = usagePlans(view).find((p) => p.account.vendor === "claude")!;
		render(
			<ServicesProvider source={source} ui={createUiStore()}>
				<AccountSection plan={plan} view={view} now={NOW} first />
			</ServicesProvider>
		);
		const section = screen.getByRole("region", { name: "Claude Max" });
		expect(within(section).getByRole("status")).toHaveTextContent("Refilled 3 min ago.");
		expect(within(section).getByText("Did that use one of your 2 resets?")).toBeInTheDocument();
		fireEvent.click(within(section).getByRole("button", { name: "Yes" }));
		await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
		expect(saved.mock.calls[0]![0].reset_notes).toEqual([
			{ account: CLAUDE, count: 1, expires_at: NOW + 9 * DAY },
		]);
	});
});
