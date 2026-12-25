// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import { foldWords } from "../agent-view/format";
import { clearKept, keep } from "../agent-view/kept";
import type {
	ActionAsk,
	ActionClock,
	ActionEnd,
	AttachmentRef,
	ItemBody,
	TimelineItem,
} from "../bindings";
import { applyUpdate, EMPTY_TIMELINE, type TimelineState } from "./apply";
import { ITEM_KINDS, type ItemHead, timelineItem } from "./build";
import { type Folding, foldingOf } from "./folding";
import { isFoldRow, type StepsShown } from "./folds";
import { feedRows } from "./output";
import { createTimelineStore } from "./store";
import { turnEditsAt } from "./turn-edits";

afterEach(clearKept);

const MIN = 60_000;

const you = (delivery: "sent" | "steer" = "sent"): ItemBody => ({
	kind: "user_message",
	text: "Go on.",
	attachments: [],
	delivery,
});
const say = (text: string, streaming = false): ItemBody => ({
	kind: "assistant_message",
	text,
	streaming,
});
const ran = (command = "ls", exit_code: number | null = 0): ItemBody => ({
	kind: "command",
	command,
	cwd: null,
	exit_code,
	output: "",
	output_truncated: false,
	background: false,
});
const read: ItemBody = { kind: "file_read", path: "a.ts", lines: null };
const thought: ItemBody = { kind: "reasoning", text: "Hm.", streaming: false };
const summary: ItemBody = {
	kind: "turn_summary",
	duration_ms: 6 * MIN,
	context_tokens: 64_000,
};
const call = (server: string, name: string, over = {}): ItemBody => ({
	kind: "tool_call",
	server,
	name,
	title: null,
	input: null,
	output: null,
	...over,
});

type Line = readonly [id: string, body: ItemBody, over?: Partial<ItemHead>];

// Items whose IDs start with a turn's name and a dash belong to it.
const itemsOf = (lines: readonly Line[], from = 0): TimelineItem[] =>
	lines.map(([id, body, over], i) =>
		timelineItem(body, { id, turn: id.split("-")[0]!, ordinal: from + i, ...over })
	);

const open = (lines: readonly Line[], has_older = false): TimelineState =>
	applyUpdate(EMPTY_TIMELINE, {
		type: "reset",
		seq: 1,
		items: itemsOf(lines, 1000),
		has_older,
	});

const upsert = (state: TimelineState, ...lines: Line[]): TimelineState => {
	const from = 1000 + state.order.length;
	return applyUpdate(state, {
		type: "events",
		seq: state.seq + 1,
		events: itemsOf(lines, from).map((item) => ({
			type: "upsert",
			item: { ...item, ordinal: state.items.get(item.id)?.ordinal ?? item.ordinal },
		})),
	});
};

const newFolding = () => foldingOf(createTimelineStore());

const readRows = (
	folding: Folding,
	state: TimelineState,
	shown: StepsShown = "messages",
	resting = false
) => folding.read(state, { shown, resting, opened: folding.opened.getState() });

/** The rows, a fold as what it says. */
const rowsOf = (...args: Parameters<typeof readRows>) => {
	const { rows, folds } = readRows(...args);
	return rows.map((row) => {
		const fold = folds.get(row);
		if (!fold) return row;
		const { line, failed } = foldWords(fold);
		return [fold.open ? "v" : ">", line, ...(failed ? [failed] : [])].join(" ");
	});
};

const once = (lines: readonly Line[], shown: StepsShown = "messages", resting = false) =>
	rowsOf(newFolding(), open(lines), shown, resting);

const TURN: Line[] = [
	["a-you", you()],
	["a-think", thought],
	["a-look", say("I'll look at the header.")],
	["a-read", read],
	["a-run", ran()],
	["a-done", say("Fixed.")],
	["a-end", summary],
];

describe("a finished turn", () => {
	it("shows everything unless you ask for less", () => {
		const state = open(TURN);
		const all = readRows(newFolding(), state, "all");
		expect(all.rows).toBe(state.rows);
		expect(all.folds.size).toBe(0);
	});

	it("folds its steps, and with only the answer what it wrote on the way", () => {
		expect(once(TURN)).toEqual([
			"a-you",
			"> Worked for 6 min · 3 steps",
			"a-look",
			"a-done",
			"a-end",
		]);
		expect(once(TURN, "answer")).toEqual([
			"a-you",
			"> Worked for 6 min · 4 steps",
			"a-done",
			"a-end",
		]);
	});

	it("opens on its line and closes on it again", () => {
		const folding = newFolding();
		const state = open(TURN);
		const [fold] = [...readRows(folding, state).folds.values()];
		folding.toggle(fold!.key);
		expect(rowsOf(folding, state)).toEqual([
			"a-you",
			"v Worked for 6 min · 3 steps",
			"a-think",
			"a-look",
			"a-read",
			"a-run",
			"a-done",
			"a-end",
		]);
		folding.toggle(fold!.key);
		expect(rowsOf(folding, state)).toHaveLength(5);
	});

	it("opens for a jump to a step, and only for one that folded", () => {
		const folding = newFolding();
		const state = open(TURN);
		readRows(folding, state);
		expect(folding.openFor("a-done")).toBe(false);
		expect(folding.openFor("a-run")).toBe(true);
		expect(readRows(folding, state).rows).toContain("a-run");
		// It's open now, so there's nothing left to do.
		expect(folding.openFor("a-run")).toBe(false);
	});

	it("stays as it is with a single step, which takes no more room than its line", () => {
		const lines: Line[] = [
			["a-you", you()],
			["a-think", thought],
			["a-done", say("Fixed.")],
			["a-end", summary],
		];
		expect(once(lines)).toEqual(lines.map(([id]) => id));
	});

	it("stays as it is without an answer, since its steps are all there is", () => {
		const lines: Line[] = [
			["a-you", you()],
			["a-read", read],
			["a-run", ran()],
			["a-broke", { kind: "error", message: "The API failed", retrying: false }],
			["a-end", summary],
		];
		expect(once(lines, "answer")).toEqual(lines.map(([id]) => id));
	});

	it("says how long it took from your message to its last step without a summary", () => {
		const at = 1_800_000_000_000;
		const lines: Line[] = [
			["a-you", you(), { started_at: at }],
			["a-read", read, { completed_at: at + MIN }],
			["a-run", ran(), { completed_at: at + 3 * MIN }],
			["a-done", say("Fixed."), { completed_at: at + 3 * MIN }],
		];
		expect(once(lines, "messages", true)[1]).toBe("> Worked for 3 min · 2 steps");
		// With no times to go by, it only counts.
		const bare = lines.map(([id, body]): Line => [id, body]);
		expect(once(bare, "messages", true)[1]).toBe("> 2 steps");
	});

	it("leaves its time to the fold, and its files at the last row that shows", () => {
		const edit = {
			path: "a.ts",
			old_path: null,
			op: "modify" as const,
			additions: 1,
			deletions: 0,
			patch: null,
		};
		const withSummary = readRows(newFolding(), open(TURN));
		expect([...withSummary.told]).toEqual(["a-end"]);

		const state = open([
			["a-you", you()],
			["a-edit", { kind: "file_change", changes: [edit] }],
			["a-done", say("Fixed.")],
			["a-run", ran()],
		]);
		const folded = readRows(newFolding(), state, "messages", true);
		expect(folded.rows.filter((row) => !isFoldRow(row))).toEqual(["a-you", "a-done"]);
		expect(turnEditsAt(state, folded.ends.get("a-done")!)?.files).toHaveLength(1);
		const done = feedRows(state, undefined, folded).find((row) => row.id === "a-done");
		expect(done?.end).toBe("a-run");
	});
});

describe("what never folds", () => {
	const around = (...lines: Line[]): Line[] => [
		["a-you", you()],
		["a-read", read],
		["a-run", ran()],
		...lines,
		["a-done", say("Fixed.")],
		["a-end", summary],
	];
	const approval = (over: boolean): ItemBody => ({
		kind: "approval",
		attention: "att",
		approval_kind: "command",
		title: "Run it",
		detail: null,
		cwd: null,
		options: [],
		decided: over ? { answer: { type: "option", id: "allow_once" }, by: null, at: 1 } : null,
	});
	const action = (state: ActionEnd["state"]): ItemBody => ({
		kind: "action",
		attention: "att",
		ask: { title: "Plug it in" } as ActionAsk,
		clock: {} as ActionClock,
		end: { state, at: 1 },
	});
	const question = (answers: [] | null): ItemBody => ({
		kind: "question",
		attention: "att",
		questions: [],
		answers,
	});
	const file: AttachmentRef = {
		id: "f1",
		kind: "image",
		name: "shot.png",
		path: "/tmp/shot.png",
		bytes: 10,
		mime: "image/png",
		thumbnail: null,
	};

	const stays: [string, ItemBody, Partial<ItemHead>?][] = [
		["a step that still runs", ran("pnpm dev"), { status: "running" }],
		["a prompt that waits on you", approval(false), { status: "waiting" }],
		["a question that waits on you", question(null), { status: "waiting" }],
		["a question you answered", question([])],
		["a question that closed without you", question(null), { status: "canceled" }],
		["a prompt that closed without you", approval(false), { status: "canceled" }],
		["an action nobody did", action("expired")],
		["an action the agent went on without", action("fell_back")],
		["an error", { kind: "error", message: "No login", retrying: false }],
		["a notice", { kind: "notice", level: "warning", message: "Blocked Bash" }],
		["a plan", { kind: "plan", markdown: "1. Do it", streaming: false }],
		["a to-do that's left", { kind: "todos", todos: [{ text: "Ship", state: "pending" }] }],
		["files it sent", { kind: "agent_attachments", text: "", attachments: [file] }],
		["an update it posted", { kind: "agent_update", message: "Halfway" }],
		["a visual it showed", { kind: "agent_visual", title: "Usage", attachment: file }],
		["a file it opened for you", { kind: "agent_opened_file", path: "/a.ts" }],
		[
			"a page it published",
			call("", "Artifact", { artifact: { action: "publish", title: "Report" } }),
		],
		["an agent it started", call("maxhq", "start_agent")],
		["an agent it moved", call("maxhq", "move_agent")],
		[
			"a sub-agent",
			{
				kind: "subagent",
				subagent: null,
				agent_type: null,
				description: "Look",
				result: null,
			},
		],
		["a fork", { kind: "fork", from: "a2", title: "Header" }],
		["a fresh session", { kind: "new_session" }],
		["a kind it doesn't know", { kind: "unknown", native_kind: "new" }],
		["a message you steered in", you("steer")],
	];
	it.each(stays)("%s", (_name, body, over) => {
		for (const shown of ["messages", "answer"] as const) {
			const rows = once(around(["a-this", body, over]), shown);
			expect(rows).toContain("a-this");
			expect(rows).toContain("> Worked for 6 min · 2 steps");
		}
	});

	const folds: [string, ItemBody, Partial<ItemHead>?][] = [
		["a prompt that's over", approval(true)],
		["an action you did", action("done")],
		["a to-do list that's done", { kind: "todos", todos: [{ text: "Ship", state: "done" }] }],
		["where it compacted", { kind: "compaction", before_tokens: 9, after_tokens: 1 }],
		["a tool call like any other", call("linear", "list_issues")],
		["a step of a sub-agent", ran(), { parent: "a-sub" }],
	];
	it.each(folds)("but %s does", (_name, body, over) => {
		const rows = once(around(["a-this", body, over]));
		expect(rows).not.toContain("a-this");
		expect(rows).toContain("> Worked for 6 min · 3 steps");
	});

	it("any kind but the ones it knows it can, so a new one shows", () => {
		// Enough of every kind to go by, with nothing left open.
		const any = {
			text: "Hm.",
			streaming: false,
			delivery: "steer",
			todos: [{ text: "Ship", state: "done" }],
			answers: null,
			server: null,
			name: "x",
			command: "ls",
			exit_code: 0,
			changes: [],
			decided: {},
			end: { state: "done" },
		};
		const folded = ITEM_KINDS.filter((kind) => {
			const body = { kind, ...any } as unknown as ItemBody;
			return !once(around(["a-this", body]), "answer").includes("a-this");
		});
		expect(folded.sort()).toEqual([
			"action",
			"approval",
			"assistant_message",
			"command",
			"compaction",
			"file_change",
			"file_read",
			"reasoning",
			"search",
			"todos",
			"tool_call",
			"web",
		]);
	});

	it("a failure, unless the same thing worked later, while the line counts the rest", () => {
		const failed = { status: "failed" } as const;
		const edit = (path: string): ItemBody => ({
			kind: "file_change",
			changes: [
				{ path, old_path: null, op: "modify", additions: 1, deletions: 0, patch: null },
			],
		});
		const rows = once(
			around(
				["a-test", ran("pnpm test src/a"), failed],
				["a-lint", ran("pnpm lint", 1)],
				["a-again", ran("cd app && CI=1 pnpm test 2>&1 | tail -5")],
				["a-edit", edit("a.ts"), failed],
				["a-other", edit("b.ts")],
				["a-status", ran("git status")],
				// It found nothing, which is an answer too.
				["a-look", ran("grep -rn 'a|b' src", 1)]
			)
		);
		expect(rows).toEqual([
			"a-you",
			"> Worked for 6 min · 7 steps 2 failed",
			"a-lint",
			"a-edit",
			"a-done",
			"a-end",
		]);
	});

	it("what it said right after a message you steered in, which that answers", () => {
		const rows = once(
			around(
				["a-steer", you("steer")],
				["a-reply", say("Port 8080.")],
				["a-then", say("Going on.")]
			),
			"answer"
		);
		expect(rows).toEqual([
			"a-you",
			"> Worked for 6 min · 3 steps",
			"a-steer",
			"a-reply",
			"a-done",
			"a-end",
		]);
	});

	it("a reply on the way with something drawn in it", () => {
		const drawn = [
			"Look: ![shot](shot.png)",
			'Look: <img src="shot.png">',
			"```mermaid\ngraph TD\n```",
			'```html visual title="Use"\n<p>1</p>\n```',
		];
		for (const text of drawn)
			expect(once(around(["a-this", say(text)]), "answer")).toContain("a-this");
	});
});

describe("the turn that runs", () => {
	const running: Line[] = [
		["a-you", you()],
		["a-read", read],
		["a-run", ran()],
		["a-look", say("Nearly there.")],
	];

	it("shows everything until its summary comes", () => {
		const folding = newFolding();
		const state = open(running);
		expect(rowsOf(folding, state)).toEqual(running.map(([id]) => id));
		expect(rowsOf(folding, upsert(state, ["a-end", summary]))).toEqual([
			"a-you",
			"> Worked for 6 min · 2 steps",
			"a-look",
			"a-end",
		]);
	});

	it("without a summary, folds once the agent rests and stays so for your next message", () => {
		const folding = newFolding();
		const state = open(running);
		const folded = ["a-you", "> 2 steps", "a-look"];
		expect(rowsOf(folding, state, "messages", true)).toEqual(folded);
		// The agent is at work on the next message before that's here.
		expect(rowsOf(folding, state)).toEqual(folded);
		const next = upsert(state, ["b-you", you()], ["b-read", read]);
		expect(rowsOf(folding, next)).toEqual([...folded, "b-you", "b-read"]);
	});

	it("shows everything though its rows come before the agent looks busy", () => {
		const folding = newFolding();
		const rest = open([
			["a-you", you()],
			["a-read", read],
			["a-run", ran()],
			["a-done", say("Fixed.")],
		]);
		expect(rowsOf(folding, rest, "messages", true)).toEqual(["a-you", "> 2 steps", "a-done"]);
		// As after a device was away: a message, steps and a reply at once.
		const back = upsert(
			rest,
			["b-you", you()],
			["b-read", read],
			["b-run", ran()],
			["b-look", say("Nearly there.")]
		);
		const shown = ["a-you", "> 2 steps", "a-done", "b-you", "b-read", "b-run", "b-look"];
		expect(rowsOf(folding, back, "messages", true)).toEqual(shown);
		// Now it looks busy, and then it comes to rest.
		expect(rowsOf(folding, back, "messages", false)).toEqual(shown);
		expect(rowsOf(folding, back, "messages", true)).toEqual([
			...shown.slice(0, 4),
			"> 2 steps",
			"b-look",
		]);
	});

	it("that you stopped shows where it stopped, until the next one starts", () => {
		const folding = newFolding();
		const state = open([
			["a-you", you()],
			["a-read", read],
			["a-run", ran(), { status: "interrupted" }],
			["a-stop", { kind: "interrupted" }],
		]);
		expect(rowsOf(folding, state, "messages", true)).toHaveLength(4);
		expect(rowsOf(folding, upsert(state, ["b-you", you()]))).toEqual([
			"a-you",
			"> 2 steps",
			"a-stop",
			"b-you",
		]);
	});

	it("folds only once you're back at the end when you read further up", () => {
		const folding = newFolding();
		const state = open(running);
		let up = true;
		folding.watchUse(() => up);
		readRows(folding, state);
		const ended = upsert(state, ["a-end", summary]);
		expect(rowsOf(folding, ended)).toHaveLength(5);
		// More comes in below, and it still waits.
		const more = upsert(ended, ["b-you", you()]);
		expect(rowsOf(folding, more)).toHaveLength(6);
		up = false;
		folding.settle();
		expect(rowsOf(folding, more)).toEqual([
			"a-you",
			"> Worked for 6 min · 2 steps",
			"a-look",
			"a-end",
			"b-you",
		]);
	});

	it("waits too while you have one of its steps open", () => {
		const folding = newFolding();
		const state = open(running);
		readRows(folding, state);
		keep("open:a-run", true);
		const ended = upsert(state, ["a-end", summary]);
		expect(rowsOf(folding, ended)).toHaveLength(5);
		folding.settle();
		expect(rowsOf(folding, ended)).toHaveLength(4);
	});
});

describe("the rows", () => {
	it("are the same object while text streams in", () => {
		const folding = newFolding();
		const state = open([...TURN, ["b-you", you()], ["b-say", say("One", true)]]);
		const before = readRows(folding, state);
		const after = applyUpdate(state, {
			type: "events",
			seq: 2,
			events: [{ type: "append", id: "b-say", field: "text", text: " two" }],
		});
		expect(after).not.toBe(state);
		expect(readRows(folding, after)).toBe(before);
	});

	it("change when a command left running ends, though no row came or went", () => {
		const folding = newFolding();
		const state = open([
			["a-you", you()],
			["a-read", read],
			["a-look", { kind: "search", query: "x", scope: null, matches: 1 }],
			["a-serve", ran("pnpm dev"), { status: "running" }],
			["a-done", say("It's up.")],
			["a-end", summary],
		]);
		expect(readRows(folding, state).rows).toContain("a-serve");
		const over = upsert(state, ["a-serve", ran("pnpm dev")]);
		expect(over.rows).toBe(state.rows);
		expect(readRows(folding, over).rows).not.toContain("a-serve");
	});

	it("never fold replies that no turn claims into the last one", () => {
		// Replies without a turn beside messages that have one say nothing of
		// where a turn starts.
		const lines: Line[] = [
			["a-you", you()],
			["one", say("First."), { turn: null }],
			["x", read, { turn: null }],
			["b-you", you()],
			["two", say("Second."), { turn: null }],
			["y", read, { turn: null }],
			["c-you", you()],
		];
		expect(once(lines, "answer", true)).toEqual(lines.map(([id]) => id));
	});

	it("fold a sub-agent's, which come without turns", () => {
		const lines: Line[] = [
			["ask", you(), { turn: null }],
			["r1", read, { turn: null }],
			["r2", ran(), { turn: null }],
			["report", say("Found it."), { turn: null }],
		];
		expect(once(lines, "answer", true)).toEqual(["ask", "> 2 steps", "report"]);
	});
});
