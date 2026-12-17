// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import type { Agent, DeviceLink, TimelineItem } from "@maxhq/shared/bindings";
import { entities, link, workspace } from "@maxhq/shared/test/build";
import { applyUpdate, EMPTY_TIMELINE } from "@maxhq/shared/timeline/apply";
import { timelineItem } from "@maxhq/shared/timeline/build";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { ServicesProvider } from "@/app/services";
import { ConfirmHost } from "@/components/confirm";
import { Composer } from "@/composer/composer";
import { ComposerNativeProvider } from "@/composer/native";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import {
	AGENT,
	DEVICE,
	DONE,
	fakeNative,
	fakeSource,
	findTextbox,
	heldAgent,
	installBrowserFakes,
	textIn,
} from "@/composer/testing";

import { keyHint, SHORTCUTS } from "@/layout/shortcuts";

import { ItemBodyView } from "./item-row";

// The terminal module, as the menu reaches it.
const seam = vi.hoisted(() => ({
	pasteIntoDrawer: vi.fn<(agent: string, text: string) => void>(),
}));

vi.mock("@/terminal", () => ({
	useShownInPanel: () => false,
	LiveTerminal: () => null,
	useTerminalActions: () => ({
		sendInput: () => {},
		text: () => null,
		runningText: () => null,
		cellSize: () => ({ width: 8, height: 17 }),
		pasteIntoDrawer: seam.pasteIntoDrawer,
		showInDrawer: () => {},
		openAgentShell: () => {},
	}),
}));

beforeAll(installBrowserFakes);
beforeEach(() => seam.pasteIntoDrawer.mockReset());
afterEach(() => {
	cleanup();
	clearKept();
	quoteInbox.take(AGENT);
	localStorage.clear();
});

const WITH_TERMINALS = { transfers: true, tunnels: true, workspaces: true, terminals: true };

/** The Mac's link, its maxd speaking protocol 45 with terminals unless a test says otherwise. */
const macLink = (over: Partial<DeviceLink> = {}): DeviceLink =>
	link({
		id: "mac",
		name: "Mac",
		device: DEVICE,
		protocol: 45,
		capabilities: WITH_TERMINALS,
		...over,
	});

const reply = (text: string): TimelineItem =>
	timelineItem(
		{ kind: "assistant_message", text, streaming: false },
		{ id: "m1", agent: AGENT, ordinal: 1 }
	);

const BASH = "Try this:\n\n```bash\npnpm test\n```\n";

/** One timeline item, with the agent's composer below it. */
const renderItem = (
	item: TimelineItem,
	{ links = [macLink()], agent = heldAgent() }: { links?: DeviceLink[]; agent?: Agent } = {}
) => {
	const fake = fakeSource({
		agent,
		links,
		more: entities({
			workspaces: [
				workspace({
					id: "w1",
					location: { type: "folder", path: "/Users/dev/code/example-app" },
				}),
			],
		}),
	});
	const timeline = createTimelineStore();
	timeline.setState(
		applyUpdate(EMPTY_TIMELINE, { type: "reset", seq: 1, items: [item], has_older: false }),
		true
	);
	const row: RowContext = {
		agent: AGENT,
		vendor: "claude",
		timeline,
		readOnly: false,
		remote: false,
		answer: async () => DONE,
		subAgentsShown: false,
		toggleSubAgents: () => {},
	};
	const view = render(
		<ServicesProvider source={fake.source}>
			<RowProvider value={row}>
				<ItemBodyView item={item} />
			</RowProvider>
			<ComposerNativeProvider value={fakeNative().native}>
				<Composer agent={AGENT} device={DEVICE} queued={[]} timeline={timeline} />
			</ComposerNativeProvider>
			<ConfirmHost />
		</ServicesProvider>
	);
	return { ...fake, container: view.container };
};

/** The rendered code blocks, once the Markdown has drawn them. */
const findBlocks = async (container: HTMLElement) => {
	await waitFor(() => expect(container.querySelector("pre code")).not.toBeNull());
	// The view learns the Mac's link a beat after the first draw.
	await findTextbox();
};

/** Opens Run ▾ and gives its menu. */
const openRun = async () => {
	fireEvent.click(await screen.findByRole("button", { name: "Run this code" }));
	return screen.findByRole("menu");
};

const commandField = () =>
	screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Command to run" });

describe("Run ▾ on a code block", () => {
	it("offers running with ! or !! and pasting into the terminal", async () => {
		renderItem(reply(BASH));

		const menu = await openRun();

		expect(
			within(menu)
				.getAllByRole("menuitem")
				.map((each) => each.textContent)
		).toEqual([
			"RunThe agent sees the output!",
			"Run privatelyThe agent doesn't see it!!",
			`Paste into terminal${keyHint(SHORTCUTS.terminal)}`,
		]);
		expect(within(menu).getByRole("separator")).toBeInTheDocument();
	});

	it("puts the command in the composer in shell mode, ready to edit, for Run", async () => {
		renderItem(reply(BASH));
		const textbox = await findTextbox();

		fireEvent.click(
			within(await openRun()).getByRole("menuitem", { name: /^RunThe agent sees/ })
		);

		const field = await commandField();
		expect(field.value).toBe("pnpm test");
		expect(screen.getByText("Shell")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
		expect(textIn(textbox)).toBe("");
	});

	it("puts it in private mode for Run privately", async () => {
		renderItem(reply(BASH));

		fireEvent.click(within(await openRun()).getByRole("menuitem", { name: /^Run privately/ }));

		const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
			name: "Command to run privately",
		});
		expect(field.value).toBe("pnpm test");
		expect(screen.getByText("Private")).toBeInTheDocument();
		expect(screen.getByText("The agent won't see the output")).toBeInTheDocument();
	});

	it("types it into the agent's terminal panel for Paste into terminal", async () => {
		renderItem(reply(BASH));

		fireEvent.click(
			within(await openRun()).getByRole("menuitem", { name: /^Paste into terminal/ })
		);

		expect(seam.pasteIntoDrawer).toHaveBeenCalledExactlyOnceWith(AGENT, "pnpm test");
		expect(screen.queryByRole("textbox", { name: "Command to run" })).toBeNull();
	});

	it("takes only the commands of a console block, without their $ prompts", async () => {
		renderItem(reply("```console\n$ pnpm install\nPackages: +12\n$ pnpm test\nok\n```\n"));

		fireEvent.click(
			within(await openRun()).getByRole("menuitem", { name: /^RunThe agent sees/ })
		);

		expect((await commandField()).value).toBe("pnpm install\npnpm test");
	});

	it.each(["sh", "zsh", "shell", "fish"])("is on a %s block", async (lang) => {
		renderItem(reply(`\`\`\`${lang}\nls\n\`\`\`\n`));

		expect(await screen.findByRole("button", { name: "Run this code" })).toBeInTheDocument();
	});

	it("is on a block with no language that reads as commands, and takes only those", async () => {
		renderItem(reply("```\n$ pnpm install\nPackages: +12\n$ pnpm test\n```\n"));

		fireEvent.click(
			within(await openRun()).getByRole("menuitem", { name: /^RunThe agent sees/ })
		);

		expect((await commandField()).value).toBe("pnpm install\npnpm test");
	});

	it("isn't on a block with no language that holds output", async () => {
		const { container } = renderItem(reply("```\nrunning 3 tests\nok\n```\n"));
		await findBlocks(container);

		expect(screen.queryByRole("button", { name: "Run this code" })).toBeNull();
	});

	it("isn't on code that isn't commands", async () => {
		const { container } = renderItem(reply("```ts\nconst a = 1;\n```\n"));
		await findBlocks(container);

		expect(screen.queryByRole("button", { name: "Run this code" })).toBeNull();
	});

	it("isn't on a message you sent", async () => {
		const { container } = renderItem(
			timelineItem(
				{ kind: "user_message", text: BASH, attachments: [], delivery: "sent" },
				{ id: "u1", agent: AGENT, ordinal: 1 }
			)
		);
		await findTextbox();
		await waitFor(() => expect(container).toHaveTextContent("pnpm test"));

		expect(screen.queryByRole("button", { name: "Run this code" })).toBeNull();
	});

	it("isn't on the reply of an agent you only watch", async () => {
		const { container } = renderItem(reply(BASH), {
			agent: heldAgent({ control: "observed" }),
		});
		await waitFor(() => expect(container.querySelector("pre code")).not.toBeNull());

		expect(screen.queryByRole("button", { name: "Run this code" })).toBeNull();
	});

	it("is hidden while the device's maxd has no terminals", async () => {
		const { container } = renderItem(reply(BASH), { links: [macLink({ protocol: 44 })] });
		await findBlocks(container);

		expect(screen.queryByRole("button", { name: "Run this code" })).toBeNull();
	});
});

const INLINE = "Run `pnpm test` first, then `git push origin main`, on `main` with `pnpm`.";

/** The commands a reply offers to run from its inline code. */
const findInline = async (name: string) => screen.findByRole("button", { name });

const openInline = async (name = "pnpm test") => {
	fireEvent.click(await findInline(name));
	return screen.findByRole("menu", { name: "Run this command" });
};

describe("a command in inline code", () => {
	it("offers what a block does, and Copy", async () => {
		renderItem(reply(INLINE));

		const menu = await openInline();

		expect(
			within(menu)
				.getAllByRole("menuitem")
				.map((each) => each.textContent)
		).toEqual([
			"RunThe agent sees the output!",
			"Run privatelyThe agent doesn't see it!!",
			`Paste into terminal${keyHint(SHORTCUTS.terminal)}`,
			"Copypnpm test",
		]);
		expect(document.querySelectorAll("[data-command]")).toHaveLength(2);
	});

	it.each([
		["Run", /^RunThe agent sees/, "Command to run"],
		["Run privately", /^Run privately/, "Command to run privately"],
	])("fills the composer for %s, for you to run", async (_, item, name) => {
		renderItem(reply(INLINE));

		fireEvent.click(
			within(await openInline("git push origin main")).getByRole("menuitem", { name: item })
		);

		const field = await screen.findByRole<HTMLTextAreaElement>("textbox", { name });
		expect(field.value).toBe("git push origin main");
		expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
	});

	it("types it into the terminal panel, without its prompt", async () => {
		renderItem(reply("Run `$ pnpm test`."));

		fireEvent.click(
			within(await openInline("$ pnpm test")).getByRole("menuitem", {
				name: /^Paste into terminal/,
			})
		);

		expect(seam.pasteIntoDrawer).toHaveBeenCalledExactlyOnceWith(AGENT, "pnpm test");
	});

	it("is one Tab stop for a reply, with the arrows between its commands", async () => {
		renderItem(
			reply(
				"<details><summary>More</summary><code>git fetch</code></details>\n\n" +
					`${INLINE}\n\nThen \`pnpm build\`.`
			)
		);
		const [test, push, build] = [
			await findInline("pnpm test"),
			await findInline("git push origin main"),
			await findInline("pnpm build"),
		];

		expect([test, push, build].map((command) => command.tabIndex)).toEqual([0, -1, -1]);
		test.focus();
		for (const to of [push, build, build]) {
			fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
			expect(to).toHaveFocus();
		}
		fireEvent.keyDown(build, { key: "ArrowLeft" });
		expect(push).toHaveFocus();
		fireEvent.keyDown(push, { key: "Enter" });
		expect(await screen.findByRole("menu", { name: "Run this command" })).toBeVisible();
		expect(push).toHaveAttribute("aria-expanded", "true");
	});

	it("opens nothing for a click that ends a selection", async () => {
		renderItem(reply(INLINE));
		const command = await findInline("pnpm test");

		window.getSelection()!.selectAllChildren(command);
		fireEvent.click(command);

		expect(screen.queryByRole("menu")).toBeNull();
		window.getSelection()!.removeAllRanges();
	});

	it("waits until the reply is whole", async () => {
		const { container } = renderItem(
			timelineItem(
				{ kind: "assistant_message", text: INLINE, streaming: true },
				{ id: "m1", agent: AGENT, ordinal: 1 }
			)
		);
		await findTextbox();
		await waitFor(() => expect(container.querySelector("code")).not.toBeNull());

		expect(document.querySelector("[data-command]")).toBeNull();
	});

	it.each<[string, Parameters<typeof renderItem>]>([
		[
			"a message you sent",
			[
				timelineItem(
					{ kind: "user_message", text: INLINE, attachments: [], delivery: "sent" },
					{ id: "u1", agent: AGENT, ordinal: 1 }
				),
			],
		],
		["an agent you only watch", [reply(INLINE), { agent: heldAgent({ control: "observed" }) }]],
		["a device without terminals", [reply(INLINE), { links: [macLink({ protocol: 44 })] }]],
	])("isn't on %s", async (_, [item, options]) => {
		const { container } = renderItem(item, options);
		await waitFor(() => expect(container.querySelector("code")).not.toBeNull());
		if (options?.agent === undefined) await findTextbox();

		expect(document.querySelector("[data-command]")).toBeNull();
	});
});

const command = (status: "running" | "completed" | "failed" = "completed"): TimelineItem =>
	timelineItem(
		{
			kind: "command",
			command: "pnpm test",
			cwd: "/Users/dev/code/example-app",
			exit_code: status === "running" ? null : status === "failed" ? 1 : 0,
			output: "ok\n",
			output_truncated: false,
			background: false,
		},
		{ id: "c1", agent: AGENT, ordinal: 1, status }
	);

const openCommandRun = async () => {
	fireEvent.click(await screen.findByRole("button", { name: "Run this command" }));
	return screen.findByRole("menu");
};

describe("Run ▾ on a command the agent ran", () => {
	it("offers Run it yourself and Paste into terminal", async () => {
		renderItem(command());

		const menu = await openCommandRun();

		expect(
			within(menu)
				.getAllByRole("menuitem")
				.map((each) => each.textContent)
		).toEqual([
			"Run it yourselfIn the composer with !, ready to edit",
			`Paste into terminal${keyHint(SHORTCUTS.terminal)}`,
		]);
	});

	it("stages the command after ! in the composer for Run it yourself", async () => {
		renderItem(command("failed"));
		const textbox = await findTextbox();

		fireEvent.click(
			within(await openCommandRun()).getByRole("menuitem", { name: /^Run it yourself/ })
		);

		expect((await commandField()).value).toBe("pnpm test");
		expect(screen.getByText("Shell")).toBeInTheDocument();
		expect(textIn(textbox)).toBe("");
	});

	it("pastes it into the terminal panel", async () => {
		renderItem(command());

		fireEvent.click(
			within(await openCommandRun()).getByRole("menuitem", { name: /^Paste into terminal/ })
		);

		expect(seam.pasteIntoDrawer).toHaveBeenCalledExactlyOnceWith(AGENT, "pnpm test");
	});

	it("waits until the command has finished", async () => {
		const { container } = renderItem(command("running"));
		await findTextbox();
		await waitFor(() => expect(container).toHaveTextContent("pnpm test"));

		expect(screen.queryByRole("button", { name: "Run this command" })).toBeNull();
	});

	it("isn't on an agent you only watch", async () => {
		const { container } = renderItem(command(), {
			agent: heldAgent({ control: "observed" }),
		});
		await waitFor(() => expect(container).toHaveTextContent("pnpm test"));

		expect(screen.queryByRole("button", { name: "Run this command" })).toBeNull();
	});

	it("is hidden while the device's maxd has no terminals", async () => {
		const { container } = renderItem(command(), { links: [macLink({ protocol: 44 })] });
		await findTextbox();
		await waitFor(() => expect(container).toHaveTextContent("pnpm test"));

		expect(screen.queryByRole("button", { name: "Run this command" })).toBeNull();
	});
});
