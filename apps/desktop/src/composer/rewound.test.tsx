// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { clearKept } from "@maxhq/shared/agent-view/kept";
import type { TimelineItem } from "@maxhq/shared/bindings";
import { OBJECT_MARK as MARK, type QuoteRef } from "@maxhq/shared/pills/draft";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import type { SentInput } from "@maxhq/shared/pills/sent";
import { applyUpdate } from "@maxhq/shared/timeline/apply";
import { timelineItem, wentBack } from "@maxhq/shared/timeline/build";
import type { TimelineStore } from "@maxhq/shared/timeline/store";

import { startedOutput } from "@maxhq/shared/terminal/output";

import {
	AGENT,
	attachment,
	editorOf,
	findTextbox,
	installBrowserFakes,
	pillsIn,
	renderComposer,
	sentMessage,
	textIn,
	type,
} from "./testing";

beforeAll(installBrowserFakes);
beforeEach(() => {
	clearKept();
	localStorage.clear();
});

const quote: QuoteRef = {
	type: "quote",
	agent: AGENT,
	agent_title: "Fix login",
	item: "r1",
	text: "It still fails",
	position: 0,
	source: "reply",
	from: null,
};
const shot = attachment("shot.png", { kind: "image" });
const MESSAGE: SentInput = {
	text: `Look at ${MARK}: ${MARK}`,
	attachments: [shot],
	refs: [quote, { type: "attachment", id: shot.id }],
};

const goBack = (message: SentInput | null) => act(() => quoteInbox.sendRewound(AGENT, message));

describe("the message you took the agent back to", () => {
	it("is in the box with its pills and files, ready to change, and nothing is sent", async () => {
		const { source } = renderComposer();
		const textbox = await findTextbox();
		goBack(MESSAGE);
		expect(textIn(textbox)).toBe(`Look at ${MARK}: ${MARK}`);
		await waitFor(() =>
			expect(pillsIn(textbox)).toEqual([
				expect.stringMatching(/^Quote from Fix login/),
				expect.stringMatching(/shot\.png/),
			])
		);
		await waitFor(() => expect(textbox).toHaveFocus());
		expect(source.sendInput).not.toHaveBeenCalled();
		// The file went to this agent once, so it goes again as it is.
		expect(source.stageAttachments).not.toHaveBeenCalled();
		fireEvent.keyDown(textbox, { key: "Enter" });
		await waitFor(() =>
			expect(source.sendInput).toHaveBeenCalledWith(AGENT, MESSAGE_INPUT, "queue")
		);
	});

	it("goes before what you typed, and an undo leaves only that", async () => {
		renderComposer();
		const textbox = await findTextbox();
		await type(textbox, "And the header");
		goBack({ text: "Fix it", attachments: [] });
		expect(textIn(textbox)).toBe("Fix it\n\nAnd the header");
		goBack(null);
		expect(textIn(textbox)).toBe("And the header");
	});

	it("stays after an undo once you changed the box", async () => {
		renderComposer();
		const textbox = await findTextbox();
		goBack({ text: "Fix it", attachments: [] });
		await type(textbox, " now");
		goBack(null);
		expect(textIn(textbox)).toBe("Fix it now");
	});

	it("takes the place of the last one's when you go back further, until you undo that", async () => {
		renderComposer();
		const textbox = await findTextbox();
		await type(textbox, "And the header");
		goBack({ text: "Fix it", attachments: [] });
		goBack({ text: "Look at it", attachments: [] });
		expect(textIn(textbox)).toBe("Look at it\n\nAnd the header");
		goBack(null);
		expect(textIn(textbox)).toBe("Fix it\n\nAnd the header");
		goBack(null);
		expect(textIn(textbox)).toBe("And the header");
	});

	it("takes the place of a message Up brought back, and keeps the draft it put aside", async () => {
		renderComposer({ sent: [sentMessage("m1", "Now the tests", 1)] });
		const textbox = await findTextbox();
		await type(textbox, "half a thought");
		act(() => void editorOf(textbox).commands.setTextSelection(1));
		fireEvent.keyDown(textbox, { key: "ArrowUp" });
		expect(textIn(textbox)).toBe("Now the tests");
		goBack({ text: "Fix it", attachments: [] });
		expect(textIn(textbox)).toBe("Fix it\n\nhalf a thought");
	});

	it("waits for a composer that isn't there yet", async () => {
		goBack({ text: "Fix it", attachments: [] });
		renderComposer();
		const textbox = await findTextbox();
		await waitFor(() => expect(textIn(textbox)).toBe("Fix it"));
	});
});

const MESSAGE_INPUT = { ...MESSAGE, attachments: [shot.id] };

/** Takes the agent back, so that only `kept` stays. */
const cut = (timeline: TimelineStore, kept: TimelineItem[]) =>
	act(() =>
		timeline.setState(
			applyUpdate(timeline.getState(), {
				type: "reset",
				seq: 2,
				items: [...kept, timelineItem(wentBack("copy"), { id: "line", ordinal: 99 })],
				has_older: false,
			}),
			true
		)
	);

describe("a draft whose pills point at what left the conversation", () => {
	const first = sentMessage("m1", "Fix it", 1);

	it("says the quoted passage isn't there anymore", async () => {
		const said = timelineItem(
			{ kind: "assistant_message", text: quote.text, streaming: false },
			{ id: quote.item, agent: AGENT, ordinal: 2 }
		);
		const { timeline } = renderComposer({ sent: [first, said] });
		const textbox = await findTextbox();
		act(() => quoteInbox.send(AGENT, quote, false));
		await waitFor(() => expect(pillsIn(textbox)).toHaveLength(1));
		expect(pillsIn(textbox)[0]).not.toMatch(/gone/);
		cut(timeline, [first]);
		await waitFor(() => expect(pillsIn(textbox)[0]).toMatch(/, gone$/));
	});

	it("still sends the output of a command whose card went", async () => {
		const ran = timelineItem(
			{
				kind: "user_run",
				terminal: "t1",
				command: "pnpm test",
				process: { state: "exited", code: 1, signal: null },
				output: "1 failed\n",
				lines: 1,
				duration_ms: 900,
				private: false,
			} as never,
			{ id: "run", agent: AGENT, ordinal: 2 }
		);
		const { source, timeline } = renderComposer({ sent: [first, ran] });
		const textbox = await findTextbox();
		const started = startedOutput({
			command: "pnpm test",
			deviceName: "Mac",
			cwd: "~/code/example-app",
			terminal: "t1",
			at: 1,
		});
		act(() => quoteInbox.send(AGENT, started, true));
		cut(timeline, [first]);
		fireEvent.keyDown(textbox, { key: "Enter" });
		await waitFor(() => expect(source.sendInput).toHaveBeenCalled());
		expect(source.sendInput.mock.calls[0]![1].refs).toEqual([
			expect.objectContaining({ type: "output", text: "1 failed", exit_code: 1 }),
		]);
	});
});
