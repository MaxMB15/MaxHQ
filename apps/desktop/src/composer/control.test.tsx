// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
	AGENT_ACCESS_SINCE,
	type AccessLevel,
	type Permission,
	type Pick as AccessPick,
} from "@maxhq/shared/bindings";
import type { AgentRef } from "@maxhq/shared/pills/draft";
import { agent, entities, link, workspace } from "@maxhq/shared/test/build";

import { agentDrops } from "./agent-drop";
import {
	AGENT,
	DEVICE,
	findTextbox,
	installBrowserFakes,
	pillsIn,
	renderComposer,
	type,
} from "./testing";

beforeAll(installBrowserFakes);

const other = agent({ id: "a2", title: "Sidebar sort", vendor: "codex" });

/** The pill for Sidebar sort as it goes out, at `level`, or without one. */
const otherRef = (level?: AccessLevel): AgentRef => ({
	type: "agent",
	agent: "a2",
	title: "Sidebar sort",
	vendor: "codex",
	device: DEVICE,
	excerpt: null,
	...(level ? { level } : {}),
});

/** A grant `holder` holds, reaching the agents it picked. */
const grant = (holder: string, picks: AccessPick[]): Permission => ({
	id: `perm-${holder}`,
	holder: { kind: "agent", agent: holder },
	home: DEVICE,
	devices: [DEVICE],
	vendors: ["claude", "codex"],
	accounts: null,
	places: null,
	depth: 1,
	reach: "picked",
	picks,
	starts: false,
});

const picks = (agent: string): AccessPick => ({
	target: { type: "agent", agent, device: DEVICE },
	level: "control",
});

const TITLE = "Give Fix login control of Sidebar sort?";

describe("an agent pill's level", () => {
	const elementFromPoint = document.elementFromPoint;
	afterEach(() => {
		document.elementFromPoint = elementFromPoint;
	});

	/**
	 * The composer with `words` and Sidebar sort dropped after them. The
	 * Mac's maxd takes agent access unless `older`.
	 */
	const draft = async (
		words: string,
		{ permissions = [] as Permission[], older = false } = {}
	) => {
		const composer = renderComposer({
			links: older ? [] : [link({ id: "mac", device: DEVICE, protocol: AGENT_ACCESS_SINCE })],
			more: entities({
				workspaces: [workspace({ id: "w1", device: DEVICE })],
				agents: [other],
			}),
			permissions,
		});
		const textbox = await findTextbox();
		await type(textbox, words);
		document.elementFromPoint = () => textbox;
		act(() => {
			agentDrops.drop([other], { x: 10, y: 10 });
		});
		await waitFor(() => expect(pillsIn(textbox)).toHaveLength(1));
		return { ...composer, textbox };
	};

	const badge = (textbox: HTMLElement) =>
		textbox.querySelector<HTMLElement>(".pill-level") ?? undefined;

	const send = (textbox: HTMLElement) => fireEvent.keyDown(textbox, { key: "Enter" });

	const confirm = () => screen.findByRole("region", { name: TITLE });

	it("suggests Control from the words before it, and a click switches it to Read", async () => {
		const { source, textbox } = await draft("Take over ");
		await waitFor(() => expect(pillsIn(textbox)[0]).toMatch(/^Agent Sidebar sort.*, Control$/));
		expect(badge(textbox)).toHaveAccessibleName(
			"Control, asked for when you send. Click for Read."
		);

		fireEvent.click(badge(textbox)!);
		await waitFor(() => expect(pillsIn(textbox)[0]).toMatch(/, Read$/));
		expect(badge(textbox)).toHaveAccessibleName(
			"Read. Click to ask for Control when you send."
		);

		send(textbox);
		await waitFor(() =>
			expect(source.sendInput).toHaveBeenCalledWith(
				AGENT,
				expect.objectContaining({ refs: [otherRef("read")] }),
				"queue"
			)
		);
		expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
		expect(source.grantControl).not.toHaveBeenCalled();
	});

	it("suggests Read when the words only ask it to look", async () => {
		const { textbox } = await draft("Summarize ");
		await waitFor(() => expect(pillsIn(textbox)[0]).toMatch(/, Read$/));
	});

	it("asks before giving Control, ignores Return, and grants it before the message", async () => {
		const { source, textbox } = await draft("Take over ");
		send(textbox);
		const box = await confirm();
		expect(
			within(box).getByText(
				"Return doesn't answer this, so a quick send can't give control by mistake."
			)
		).toBeInTheDocument();
		fireEvent.keyDown(box, { key: "Enter" });
		expect(source.sendInput).not.toHaveBeenCalled();
		expect(within(box).getByRole("button", { name: "Until you take it back" })).toHaveAttribute(
			"aria-pressed",
			"true"
		);

		fireEvent.click(within(box).getByRole("button", { name: "Allow and send" }));
		await waitFor(() =>
			expect(source.sendInput).toHaveBeenCalledWith(
				AGENT,
				expect.objectContaining({ refs: [otherRef("control")] }),
				"queue"
			)
		);
		expect(source.grantControl).toHaveBeenCalledWith(
			AGENT,
			DEVICE,
			"a2",
			DEVICE,
			"revoked",
			null
		);
		expect(source.grantControl.mock.invocationCallOrder[0]).toBeLessThan(
			source.sendInput.mock.invocationCallOrder[0]!
		);
		expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
	});

	it("gives control until the reply ends when you pick that", async () => {
		const { source, textbox } = await draft("Take over ");
		send(textbox);
		const box = await confirm();
		fireEvent.click(
			within(box).getByRole("button", { name: "Until Fix login finishes this reply" })
		);
		fireEvent.click(within(box).getByRole("button", { name: "Allow and send" }));
		await waitFor(() => expect(source.sendInput).toHaveBeenCalled());
		expect(source.grantControl).toHaveBeenCalledWith(
			AGENT,
			DEVICE,
			"a2",
			DEVICE,
			"reply_ends",
			null
		);
	});

	it("sends Control without asking when the agent already holds it", async () => {
		const { source, textbox } = await draft("Take over ", {
			permissions: [grant(AGENT, [picks("a2")])],
		});
		await waitFor(() =>
			expect(badge(textbox)).toHaveAccessibleName("Control, already given. Click for Read.")
		);
		send(textbox);
		await waitFor(() =>
			expect(source.sendInput).toHaveBeenCalledWith(
				AGENT,
				expect.objectContaining({ refs: [otherRef("control")] }),
				"queue"
			)
		);
		expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
		expect(source.grantControl).not.toHaveBeenCalled();
	});

	it("warns when the two would control each other", async () => {
		const { textbox } = await draft("Take over ", {
			permissions: [grant("a2", [picks(AGENT)])],
		});
		send(textbox);
		expect(
			within(await confirm()).getByText(
				"Sidebar sort already controls Fix login, so they would control each other."
			)
		).toBeInTheDocument();
	});

	it("keeps the draft and says why when the grant is refused", async () => {
		const { source, textbox } = await draft("Take over ");
		source.grantControl.mockResolvedValueOnce({
			status: "ok",
			data: { status: "refused", reason: "An agent already controls itself." },
		});
		send(textbox);
		fireEvent.click(within(await confirm()).getByRole("button", { name: "Allow and send" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"An agent already controls itself."
		);
		expect(source.sendInput).not.toHaveBeenCalled();
		expect(pillsIn(textbox)).toHaveLength(1);
	});

	it("keeps editing from the button or Escape, and sends nothing", async () => {
		const { source, textbox } = await draft("Take over ");
		send(textbox);
		fireEvent.click(within(await confirm()).getByRole("button", { name: "Keep editing" }));
		await waitFor(() => expect(screen.queryByRole("region", { name: TITLE })).toBeNull());

		send(textbox);
		fireEvent.keyDown(await confirm(), { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("region", { name: TITLE })).toBeNull());
		expect(source.sendInput).not.toHaveBeenCalled();
		expect(source.grantControl).not.toHaveBeenCalled();
		expect(pillsIn(textbox)).toHaveLength(1);
	});

	it("sends the pill at Read when you send with Read only", async () => {
		const { source, textbox } = await draft("Take over ");
		send(textbox);
		fireEvent.click(
			within(await confirm()).getByRole("button", { name: "Send with Read only" })
		);
		await waitFor(() =>
			expect(source.sendInput).toHaveBeenCalledWith(
				AGENT,
				expect.objectContaining({ refs: [otherRef("read")] }),
				"queue"
			)
		);
		expect(source.grantControl).not.toHaveBeenCalled();
	});

	it("only reads across a maxd too old for control, and sends no level", async () => {
		const { source, textbox } = await draft("Take over ", { older: true });
		await waitFor(() => expect(pillsIn(textbox)[0]).toMatch(/, Read$/));
		const fixed = badge(textbox)!;
		expect(fixed.tagName).toBe("SPAN");
		expect(fixed).toHaveAttribute("data-fixed");
		expect(fixed).toHaveAttribute(
			"title",
			"Mac runs an older maxd, so this pill can only read."
		);

		send(textbox);
		await waitFor(() =>
			expect(source.sendInput).toHaveBeenCalledWith(
				AGENT,
				expect.objectContaining({ refs: [otherRef()] }),
				"queue"
			)
		);
		expect(source.sendInput.mock.calls[0]![1].refs![0]).not.toHaveProperty("level");
		expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
		expect(source.grantControl).not.toHaveBeenCalled();
	});
});
