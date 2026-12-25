// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A heavy day of sample data, for measuring the app: sixty agents on four
// devices, ten of them working, and conversations of five thousand items with
// long code, diffs and Markdown. The working agents send their context four
// times a second each, as the manager paces them, and one whose conversation
// is open streams a reply, a command and an edit over and over. Only the
// build of vite.bench.config.ts has it, in place of `@/data`. The page's query
// changes it: `?items=` sets how long the conversations are, `?page=` how much
// of one comes at once, `?quiet` keeps everything still, `?cards` puts
// cards over the ends of every conversation, and `?pictures` puts one in every
// long answer, which loads a moment after its row shows.

import type {
	Agent,
	AgentId,
	ChangedFile,
	ChangesRead,
	FileEdit,
	ItemId,
	TimelineEvent,
	TimelineItem,
	TimelineUpdate,
} from "@maxhq/shared/bindings";
import type { Entity } from "@maxhq/shared/fleet/wire";
import { say, you } from "@maxhq/shared/data/mock-timeline";
import { DEVBOX, DEVBOX_LINK, seed } from "@maxhq/shared/data/mock-view";
import type { DataSource } from "@maxhq/shared/data/source";
import { withText } from "@maxhq/shared/timeline/apply";

import { mockSource } from "../data/mock-source";
import { listening, runawayUsage } from "./crowded";
import { countRenders } from "../test/renders";

export type { DataSource } from "@maxhq/shared/data/source";

const AGENTS = 60;
const WORKING = 10;
/** How often a working agent sends its context, as the manager paces it. */
const PACE_MS = 250;
/** How often a streaming reply grows, about as often as a CLI sends a piece. */
const STREAM_MS = 33;
/** How long an older page takes to come. */
const OLDER_MS = 60;
/** How long a picture in a reply takes to come. */
const PICTURE_MS = 150;
const MINUTE = 60_000;

const query = new URLSearchParams(location.search);
const ITEMS = Number(query.get("items") ?? 5000);
/** Items in one page, 200 as the backend sends them. */
const PAGE = Number(query.get("page") ?? 200);
const QUIET = query.has("quiet");
const CARDS = query.has("cards");
const PICTURES = query.has("pictures");

const pick = <T>(list: readonly T[], n: number): T => list[n % list.length] as T;

// Conversations ---------------------------------------------------------------

const FILES = [
	"src/player/thumbnails.ts",
	"crates/daemon/src/replica.rs",
	"src/feed/stop-times.tsx",
	"pipeline/audio.py",
	"config/deploy.yaml",
];

const LANGS = ["ts", "rust", "tsx", "python", "yaml"];

const codeLine = (n: number): string =>
	pick(
		[
			`const frame${n} = await decode(video, { at: ${n} * STEP, width: 320, height: 180 });`,
			`if (cache.has(key${n})) return cache.get(key${n}) ?? fallback(${n});`,
			`	// Step ${n} keeps the last answer while the new one is on its way.`,
			`export function step${n}(input: Input, signal: AbortSignal): Promise<Output> {`,
			`	return queue.push(() => draw(frames[${n}], ${n} * WIDTH), { signal });`,
			"}",
			"",
		],
		n
	);

const code = (n: number, lines: number): string =>
	`\`\`\`${pick(LANGS, n)}\n${Array.from({ length: lines }, (_, i) => codeLine(n + i)).join("\n")}\n\`\`\``;

/** A long answer: headings, lists, a table, inline code, a link and two code blocks. */
const longAnswer = (n: number): string => `## What changed in step ${n}

The cache kept every answer, so a login that ran out still showed **${n % 100}% left**. It now
asks again after thirty seconds, and \`${pick(FILES, n)}\` has a test for it. See
[the notes](https://example.com/notes/${n}) for why the old way was there.

- **Reads** go through \`cache.get\`, which drops an answer once it's old.
- **Writes** keep the time they were made, so nothing else has to know.
	- A write while a read is on its way wins.
	- A read that fails keeps the last answer and says so.
- The meter draws from the kept answer, and only the poll asks.

${code(n, 28 + (n % 5) * 14)}

| File | Lines | Covered |
| --- | ---: | --- |
| \`src/cache.rs\` | ${n % 300} | yes |
| \`src/usage/meter.rs\` | ${n % 90} | yes |
| \`tests/cache.rs\` | ${n % 40} | new |

> A redraw never asks. That's what made the old meter slow.
${PICTURES ? `\n![The meter in step ${n}](shots/meter-${n}.png)\n` : ""}
1. Run the tests again with a cold cache.
2. Look at the meter while two logins poll at once.

${code(n + 3, 12)}

That leaves the poll itself, which I'd do next.`;

// Wide and tall ones, so some aren't as high as the room kept for them.
const picture = (path: string): string => {
	const n = Number(/\d+/.exec(path)?.[0] ?? 0);
	const [width, height] = pick(
		[
			[1280, 720],
			[1200, 500],
			[600, 1300],
		] as const,
		n
	);
	return `data:image/svg+xml,${encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="steelblue"/></svg>`
	)}`;
};

const patch = (path: string, n: number, lines: number): FileEdit => {
	const added = Array.from({ length: lines }, (_, i) => `+${codeLine(n + i)}`);
	const removed = Array.from(
		{ length: Math.ceil(lines / 3) },
		(_, i) => `-${codeLine(n + 90 + i)}`
	);
	const around = [` ${codeLine(n)}`, ` ${codeLine(n + 1)}`, ` ${codeLine(n + 2)}`];
	const before = around.length * 2 + removed.length;
	const after = around.length * 2 + added.length;
	return {
		path,
		old_path: null,
		op: "modify",
		additions: added.length,
		deletions: removed.length,
		patch: [
			`diff --git a/${path} b/${path}`,
			`--- a/${path}`,
			`+++ b/${path}`,
			`@@ -${10 + n},${before} +${10 + n},${after} @@`,
			...around,
			...removed,
			...added,
			...around,
			"",
		].join("\n"),
	};
};

type Body<K extends TimelineItem["kind"]> = Omit<
	Extract<TimelineItem, { kind: K }>,
	"id" | "agent" | "turn" | "parent" | "ordinal" | "status" | "started_at" | "completed_at"
>;
type AnyBody = { [K in TimelineItem["kind"]]: Body<K> }[TimelineItem["kind"]];

const command = (n: number, lines: number, code: number | null): AnyBody => ({
	kind: "command",
	command: pick(["cargo test -p daemon", "pnpm test src/cache", "git diff --stat HEAD~3"], n),
	cwd: "/Users/me/code/example-app",
	output: Array.from(
		{ length: lines },
		(_, i) => `test cache::tests::case_${n + i} ... ok (${(n + i) % 90} ms)\n`
	).join(""),
	output_truncated: false,
	exit_code: code,
	background: false,
});

// One item of a conversation, the same every time for the same number: a turn
// is twenty items, with two long answers, three edits and two test runs.
const bodyAt = (n: number): AnyBody => {
	const path = pick(FILES, n);
	switch (n % 20) {
		case 0:
			return you(
				`Round ${n / 20 + 1}. The meter still asks too often, find out why.`
			) as AnyBody;
		case 1:
			return {
				kind: "reasoning",
				text: `Start from \`${path}\`, where the answer is kept, then follow who asks for it.`,
				streaming: false,
			};
		case 5:
		case 14:
			return say(longAnswer(n)) as AnyBody;
		case 7:
		case 11:
		case 15:
			return { kind: "file_change", changes: [patch(path, n, 20 + (n % 60))] };
		case 8:
		case 16:
			return command(n, 40 + (n % 80), 0);
		case 18:
			return say(
				`The cache holds up. \`${path}\` has the change, and its tests pass.`
			) as AnyBody;
		case 19:
			return {
				kind: "turn_summary",
				duration_ms: 92_000,
				context_tokens: 60_000 + n,
			} as AnyBody;
		default:
			return { kind: "file_read", path, lines: n % 2 === 0 ? `${n}-${n + 60}` : null };
	}
};

type Listener = (update: TimelineUpdate, live: boolean) => void;

/** One open conversation. */
type Talk = {
	items: TimelineItem[];
	seq: number;
	readonly listeners: Set<Listener>;
	timer: ReturnType<typeof setInterval> | null;
};

const talks = new Map<AgentId, Talk>();

const itemOf = (agent: AgentId, n: number, now: number, body: AnyBody, open = false) =>
	({
		id: `${agent}:${n}`,
		agent,
		turn: `${agent}:turn-${Math.floor(n / 20)}`,
		parent: null,
		ordinal: n,
		status: open ? "running" : "completed",
		started_at: now,
		completed_at: open ? null : now + 3000,
		...body,
	}) as TimelineItem;

const talkOf = (agent: AgentId): Talk => {
	const held = talks.get(agent);
	if (held) return held;
	const from = Date.now() - ITEMS * 9000;
	const talk: Talk = {
		items: Array.from({ length: ITEMS }, (_, n) =>
			itemOf(agent, n, from + n * 9000, bodyAt(n))
		),
		seq: 1,
		listeners: new Set(),
		timer: null,
	};
	talks.set(agent, talk);
	return talk;
};

const emit = (talk: Talk, events: TimelineEvent[]) => {
	for (const event of events) {
		if (event.type === "upsert") {
			const at = talk.items.findLastIndex((item) => item.id === event.item.id);
			if (at < 0) talk.items.push(event.item);
			else talk.items[at] = event.item;
		} else if (event.type === "append") {
			const at = talk.items.findLastIndex((item) => item.id === event.id);
			const item = talk.items[at];
			if (item) talk.items[at] = withText(item, event.field, event.text);
		}
	}
	talk.seq += 1;
	for (const listener of [...talk.listeners])
		listener({ type: "events", seq: talk.seq, events }, true);
};

// The steps of one streamed turn, one for each time the CLI says something.
// eslint-disable-next-line func-style -- an arrow function can't yield.
function* turnOf(agent: AgentId, talk: Talk): Generator<TimelineEvent[]> {
	const add = (body: AnyBody, open: boolean) => {
		const item = itemOf(agent, talk.items.length, Date.now(), body, open);
		return { id: item.id, events: [{ type: "upsert", item }] satisfies TimelineEvent[] };
	};
	const end = (id: ItemId): TimelineEvent[] => {
		const item = talk.items.findLast((one) => one.id === id);
		if (!item) return [];
		const done = { ...item, status: "completed", completed_at: Date.now() } as TimelineItem;
		return [
			{
				type: "upsert",
				item: "streaming" in done ? ({ ...done, streaming: false } as TimelineItem) : done,
			},
		];
	};
	yield add(you("Now do the poll.") as AnyBody, false).events;
	const text = longAnswer(talk.items.length);
	const answer = add({ kind: "assistant_message", text: "", streaming: true } as AnyBody, true);
	yield answer.events;
	// Three words at a time, spaces and line breaks included.
	for (const piece of text.match(/(?:\S+\s*){1,3}/g) ?? [])
		yield [{ type: "append", id: answer.id, field: "text", text: piece }];
	yield end(answer.id);
	const tests = add(command(talk.items.length, 0, null), true);
	yield tests.events;
	for (let line = 0; line < 60; line++)
		yield [
			{
				type: "append",
				id: tests.id,
				field: "output",
				text: `test cache::tests::live_${line} ... ok\n`,
			},
		];
	yield end(tests.id);
	yield add(
		{ kind: "file_change", changes: [patch(pick(FILES, talk.items.length), 7, 60)] },
		false
	).events;
}

const stream = (agent: AgentId, talk: Talk) => {
	if (QUIET || talk.timer !== null) return;
	let turn = turnOf(agent, talk);
	talk.timer = setInterval(() => {
		let step = turn.next();
		if (step.done) {
			turn = turnOf(agent, talk);
			step = turn.next();
		}
		if (!step.done) emit(talk, step.value);
	}, STREAM_MS);
};

// The view --------------------------------------------------------------------

const EXTRA = [
	{ device: "dev-bench-a", link: "link-bench-a", name: "buildbox" },
	{ device: "dev-bench-b", link: "link-bench-b", name: "studio" },
];

/** What the sample data has, with two more devices and enough agents for a heavy day. */
const heavyView = (sample: readonly Entity[]): Entity[] => {
	const now = Date.now();
	// The agents that only show one kind of row leave their places to busier ones.
	const entities = sample.filter((e) => e.entity !== "agent" || !e.id.startsWith("agent-ex-"));
	const box = entities.find((e) => e.entity === "device" && e.id === DEVBOX);
	const link = entities.find((e) => e.entity === "device_link" && e.id === DEVBOX_LINK);
	if (box?.entity !== "device" || link?.entity !== "device_link")
		throw new Error("The sample data has no devbox.");
	const devices = EXTRA.flatMap((extra): Entity[] => [
		{ ...box, id: extra.device, name: extra.name },
		{ ...link, id: extra.link, name: extra.name, device: extra.device },
	]);
	const projects = entities.flatMap((e) => (e.entity === "project" ? [e.id] : []));
	const places = EXTRA.flatMap((extra) =>
		projects.map((project): Entity => ({
			entity: "workspace",
			id: `ws-${extra.device}-${project}`,
			project,
			device: extra.device,
			location: { type: "folder", path: `/home/me/code/${project}` },
		}))
	);
	const homes = [...entities, ...places].flatMap((e) => (e.entity === "workspace" ? [e.id] : []));
	const have = entities.filter((e) => e.entity === "agent" && e.parent === null).length;
	const agents = Array.from({ length: Math.max(0, AGENTS - have) }, (_, n): Entity => {
		const busy = n < WORKING;
		return {
			entity: "agent",
			...seed(now, {
				id: `bench-${n}`,
				workspace: pick(homes, n),
				title: `${busy ? "Working" : "Resting"} agent ${n}`,
				control: "held",
				model: "claude-opus-4-5",
				activity: { state: busy ? "busy" : pick(["idle", "done_unread"] as const, n) },
				context: { used_tokens: 20_000 + n * 1000, window_tokens: 200_000 },
				last_activity_at: now - n * MINUTE,
				...(CARDS ? { usage: runawayUsage(now) } : {}),
			}),
		};
	});
	const ports = agents.flatMap((agent): Entity[] =>
		CARDS && agent.entity === "agent"
			? [{ entity: "listening_port", ...listening(now, agent) }]
			: []
	);
	return [...entities, ...devices, ...places, ...agents, ...ports];
};

// A checkout with a big change: eighty files, and three thousand lines in one.
const CHANGED = Array.from({ length: 80 }, (_, n) => ({
	path: `src/feature-${n % 9}/part-${n}.ts`,
	lines: n === 0 ? 3000 : 30 + ((n * 37) % 300),
}));

const changed = (read: ChangesRead): ChangesRead => {
	if (read.kind !== "files") return read;
	const files = CHANGED.map(({ path, lines }): ChangedFile => ({
		path,
		from: null,
		status: "modified",
		additions: lines,
		deletions: Math.ceil(lines / 3),
		binary: false,
		untracked: false,
		conflict: false,
		stamp: "18a3f2c0-1f4",
	}));
	return {
		kind: "files",
		changes: {
			...read.changes,
			files,
			files_total: files.length,
			additions: files.reduce((sum, file) => sum + file.additions, 0),
			deletions: files.reduce((sum, file) => sum + file.deletions, 0),
		},
	};
};

// For scripts/bench/desktop-ui.mjs, which calls `counted` on each commit.
const watchRenders = () => {
	const { renders, counted, reset } = countRenders(document.getElementById("root")!);
	const report = () => ({
		commits: renders.commits,
		rows: [...renders.byName]
			.map(([name, count]) => ({
				name,
				renders: count,
				"for nothing": renders.idle.get(name) ?? 0,
				ms: Math.round((renders.ms.get(name) ?? 0) * 10) / 10,
			}))
			.sort((a, b) => b.renders - a.renders),
	});
	Object.assign(window, { benchRenders: { counted, reset, report } });
};

/** The heavy day, as the source of the app's data. */
export const createSource = (): DataSource => {
	watchRenders();
	const base = mockSource({ tick: false });
	const mine = (agent: AgentId) => agent.startsWith("bench-");
	let seq = 0;
	let agents: (Entity & Agent)[] = [];
	return {
		...base,
		snapshot: async () => {
			const entities = heavyView((await base.snapshot()).entities as Entity[]);
			agents = entities.filter(
				(e): e is Entity & Agent =>
					e.entity === "agent" && mine(e.id) && e.activity.state === "busy"
			);
			return { seq, entities } as Awaited<ReturnType<DataSource["snapshot"]>>;
		},
		subscribe: async (onDelta) => {
			const stop = await base.subscribe((delta) => onDelta({ ...delta, seq: ++seq }));
			if (QUIET) return stop;
			// Each agent on its own beat, spread over the pace, as they run apart.
			const beat = setInterval(() => {
				const agent = agents.shift();
				if (!agent?.context) return;
				const next = {
					...agent,
					last_activity_at: Date.now(),
					context: { ...agent.context, used_tokens: agent.context.used_tokens + 40 },
				};
				agents.push(next);
				// Parsed afresh, as each send from the backend is.
				const value = JSON.parse(JSON.stringify(next)) as typeof next;
				onDelta({ seq: ++seq, changes: [{ op: "upsert", value }] });
			}, PACE_MS / WORKING);
			return () => {
				clearInterval(beat);
				stop();
			};
		},
		openTimeline: async (agent, onUpdate) => {
			if (!mine(agent)) return base.openTimeline(agent, onUpdate);
			const talk = talkOf(agent);
			talk.listeners.add(onUpdate);
			onUpdate(
				{
					type: "reset",
					seq: talk.seq,
					// Parsed afresh, as what comes from the backend is.
					items: JSON.parse(JSON.stringify(talk.items.slice(-PAGE))) as TimelineItem[],
					has_older: talk.items.length > PAGE,
				},
				false
			);
			if (agents.some((one) => one.id === agent)) stream(agent, talk);
			return () => {
				talk.listeners.delete(onUpdate);
				if (talk.listeners.size > 0) return;
				if (talk.timer !== null) clearInterval(talk.timer);
				// Made again on the next open, so what the page holds is the app's own.
				talks.delete(agent);
			};
		},
		media: async (agent, path, ...rest) => {
			if (!mine(agent)) return base.media(agent, path, ...rest);
			await new Promise((resolve) => setTimeout(resolve, PICTURE_MS));
			const url = picture(path);
			return { status: "ok", data: { kind: "cached", url, size: url.length } };
		},
		loadOlder: async (agent, before) => {
			if (!mine(agent)) return base.loadOlder(agent, before);
			const talk = talkOf(agent);
			const page = talk.items.slice(Math.max(0, before - PAGE), before);
			setTimeout(() => {
				for (const listener of [...talk.listeners])
					listener(
						{
							type: "older",
							items: JSON.parse(JSON.stringify(page)) as TimelineItem[],
							has_older: before > PAGE,
						},
						false
					);
			}, OLDER_MS);
			return { status: "ok", data: null };
		},
		readChanges: async (agent, ask) => {
			if (!mine(agent)) return base.readChanges(agent, ask);
			if (ask.part.kind === "patches")
				return {
					kind: "patches",
					patches: ask.part.paths.map(({ path }) => {
						const lines = CHANGED.find((file) => file.path === path)?.lines ?? 10;
						return { path, patch: patch(path, lines, lines).patch, missing: null };
					}),
				};
			const read = await base.readChanges(agent, ask);
			return read && changed(read);
		},
	};
};
