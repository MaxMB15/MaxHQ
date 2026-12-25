// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { openOwnView, openSettingsWindow } from "@/test/settings";
import { CLI_SCENARIO } from "@maxhq/shared/data/mock-clis";
import type { ActionResult, DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

afterEach(() => {
	vi.restoreAllMocks();
});

const show = async (source: DataSource) => {
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	await screen.findAllByRole("button", { name: /devbox/ });
};

const sample = () =>
	mockSource({ now: () => NOW, tick: false, scenario: CLI_SCENARIO.id, stepMs: 1 });

const card = (name: string) => screen.findByRole("region", { name: `Agent CLIs on ${name}` });

const picker = (region: HTMLElement, cli: string, name: string) =>
	within(region).getByRole("combobox", { name: new RegExp(`^How ${cli} updates on ${name}`) });

// Picks an option with a mouse press, which is what a Base UI item takes.
const pick = async (box: HTMLElement, option: string) => {
	fireEvent.click(box);
	const found = (await screen.findAllByRole("option")).find((o) =>
		o.textContent?.startsWith(option)
	);
	if (!found) throw new Error(`No option ${option}`);
	fireEvent.pointerDown(found, { pointerType: "mouse" });
	fireEvent.click(found);
	await waitFor(() => expect(screen.queryAllByRole("option")).toEqual([]));
};

describe("the Agent CLIs page", () => {
	it("is found by what people search for", async () => {
		await show(sample());
		const { nav } = await openSettingsWindow();
		const field = within(nav).getByRole("searchbox", { name: "Search settings" });
		for (const words of ["update claude", "claude version", "codex", "cli"]) {
			fireEvent.change(field, { target: { value: words } });
			const views = await within(nav).findByRole("group", { name: "More" });
			expect(within(views).getByText(/Agent CLIs|Agent/)).toBeInTheDocument();
		}
	});

	it("shows every device with its CLIs, and checks or updates them all", async () => {
		const source = sample();
		const check = vi.spyOn(source, "checkTools");
		const update = vi.spyOn(source, "updateTools");
		await show(source);
		const dialog = await openOwnView("Agent CLIs");
		expect(within(dialog).getByText("5 CLIs are behind")).toBeInTheDocument();
		expect(within(await card("Mac")).getByText("2.1.358")).toBeInTheDocument();
		expect(within(await card("away-box")).getByText("Not connected")).toBeInTheDocument();
		const old = await card("old-box");
		expect(
			within(old).getByText("old-box's maxd is too old for this. Update it first.")
		).toBeInTheDocument();

		fireEvent.click(within(dialog).getByRole("button", { name: "Check now" }));
		expect(check.mock.calls.map(([device]) => device).sort()).toEqual([
			"dev-build-box",
			"dev-devbox",
			"dev-mac",
		]);
		await waitFor(() => expect(within(dialog).getByText("Checked")).toBeInTheDocument());
		fireEvent.click(within(dialog).getByRole("button", { name: "Update all" }));
		expect(update.mock.calls.map(([device, tools]) => [device, tools.length])).toEqual([
			["dev-build-box", 1],
			["dev-devbox", 2],
			["dev-old-box", 1],
		]);
	});

	it("keeps both changes when you switch two CLIs before the device answers", async () => {
		const inner = sample();
		// Each save waits until the test lets the device answer.
		const waiting: (() => void)[] = [];
		const save = vi.fn(
			(settings: Parameters<DataSource["setDeviceSettings"]>[0]) =>
				new Promise<ActionResult>((resolve) => {
					waiting.push(() => void inner.setDeviceSettings(settings).then(resolve));
				})
		);
		await show({ ...inner, setDeviceSettings: save });
		await openOwnView("Agent CLIs");
		const region = await card("devbox");
		await pick(picker(region, "Claude", "devbox"), "Off");
		await pick(picker(region, "Codex", "devbox"), "Ask");
		expect(picker(region, "Claude", "devbox")).toHaveTextContent("Off");
		expect(picker(region, "Codex", "devbox")).toHaveTextContent("Ask");
		// The second goes out once the first is answered, so it can't overtake it.
		expect(save).toHaveBeenCalledTimes(1);
		await act(async () => waiting.shift()!());
		await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
		// The device has the first by now, and the page still shows both.
		expect(picker(region, "Claude", "devbox")).toHaveTextContent("Off");
		expect(picker(region, "Codex", "devbox")).toHaveTextContent("Ask");
		expect(save.mock.calls[1]![0].cli_updates).toMatchObject({ claude: "off", codex: "ask" });
		await act(async () => waiting.shift()!());
		await waitFor(() => expect(within(region).getByText("Saved")).toBeInTheDocument());
		expect(picker(region, "Claude", "devbox")).toHaveTextContent("Off");
		expect(picker(region, "Codex", "devbox")).toHaveTextContent("Ask");
	});

	it("rolls a CLI back after asking, and says it stays off that version", async () => {
		const source = sample();
		const back = vi.spyOn(source, "rollBackTool");
		await show(source);
		await openOwnView("Agent CLIs");
		const mac = await card("Mac");
		fireEvent.click(within(mac).getByRole("button", { name: "Roll back to 2.1.352" }));
		const ask = await screen.findByRole("alertdialog");
		expect(ask).toHaveTextContent("Roll Claude back to 2.1.352?");
		expect(back).not.toHaveBeenCalled();
		fireEvent.click(within(ask).getByRole("button", { name: "Roll back" }));
		await waitFor(() =>
			expect(back).toHaveBeenCalledWith("dev-mac", {
				tool: "claude",
				place: { type: "host" },
			})
		);
		expect(
			await within(mac).findByText("Skips 2.1.358, which you rolled back from")
		).toBeInTheDocument();
	});

	it("lists the other copies when you ask, and the command for one you update yourself", async () => {
		await show(sample());
		await openOwnView("Agent CLIs");
		const mac = await card("Mac");
		expect(within(mac).queryByText("/opt/homebrew/bin/claude (2.1.340)")).toBeNull();
		fireEvent.click(
			within(mac).getByRole("button", { name: "2 other copies agents don't use" })
		);
		expect(within(mac).getByText("/opt/homebrew/bin/claude (2.1.340)")).toBeInTheDocument();
		expect(within(mac).getByText("brew upgrade codex")).toBeInTheDocument();
		expect(within(mac).getAllByRole("button", { name: "Copy command" })).toHaveLength(1);
	});

	it("opens from the Updates card and from an update's row in the bell", async () => {
		await show(sample());
		const { dialog } = await openSettingsWindow();
		const updates = within(dialog).getByRole("region", { name: "Updates" });
		expect(updates).toHaveTextContent("5 CLIs are behind");
		fireEvent.click(within(updates).getByRole("button", { name: "Show Agent CLIs" }));
		expect(await card("Mac")).toBeInTheDocument();
		fireEvent.click(within(dialog).getByRole("button", { name: "Close settings" }));

		fireEvent.click(
			screen.getByRole("button", { name: /^\d+ notifications, \d+ agents need you$/ })
		);
		const earlier = await screen.findByRole("region", { name: "Earlier" });
		const row = await within(earlier).findByText(
			"Mac · Updated to 2.1.358, with Opus 5.6 and Sonnet 5.6"
		);
		fireEvent.click(row);
		expect(await card("Mac")).toBeInTheDocument();
	});
});

describe("an agent whose CLI is older than its device's", () => {
	it("says so at the model, with Restart CLI now", async () => {
		const source = sample();
		const restart = vi.spyOn(source, "restartCli");
		const ui = createUiStore();
		render(
			<FixedNow value={NOW}>
				<App source={source} ui={ui} />
			</FixedNow>
		);
		fireEvent.click((await screen.findAllByRole("button", { name: /Release checklist/ }))[0]!);
		// The composer's chip has the dot, and the header's opens the same menu.
		const marked = (await screen.findAllByRole("button", { name: /^Model:/ })).filter((chip) =>
			chip.querySelector("[data-mark]")
		);
		expect(marked).toHaveLength(1);
		fireEvent.click(marked[0]!);
		const menu = await screen.findByRole("menu");
		const item = within(menu).getByRole("menuitem", { name: /Restart CLI now/ });
		// The sample's CLI isn't running, so there's none to restart.
		expect(menu).toHaveTextContent(
			"Its CLI runs 2.1.352. It moves to 2.1.358 once idle for 10 minutes. Its CLI isn't running."
		);
		expect(item).toHaveAttribute("aria-disabled", "true");
		expect(restart).not.toHaveBeenCalled();
	});
});

describe("a newer CLI than the one that lists an agent's models", () => {
	it("shows at the end of the model menu, with Update", async () => {
		const inner = sample();
		// The Mac's Claude a version behind.
		const source: DataSource = {
			...inner,
			snapshot: async () => {
				const snapshot = await inner.snapshot();
				const entities = snapshot.entities.map((e) =>
					e.entity === "device_tools" && e.device === "dev-mac"
						? {
								...e,
								tools: e.tools.map((tool) =>
									tool.kind.type === "agent" && tool.kind.tool === "claude"
										? { ...tool, version: "2.1.352" }
										: tool
								),
							}
						: e
				);
				return { ...snapshot, entities };
			},
		};
		const update = vi.spyOn(source, "updateTools");
		await show(source);
		fireEvent.click(screen.getAllByRole("button", { name: /Weekly report page/ })[0]!);
		fireEvent.click((await screen.findAllByRole("button", { name: /^Model:/ })).at(-1)!);
		const menu = await screen.findByRole("menu");
		expect(menu).toHaveTextContent("Claude 2.1.358 is out and may bring new models.");
		fireEvent.click(within(menu).getByRole("menuitem", { name: "Update" }));
		expect(update).toHaveBeenCalledWith("dev-mac", [
			{ tool: "claude", place: { type: "host" } },
		]);
	});
});
