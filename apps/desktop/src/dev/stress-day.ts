// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Sample data that's hard to lay out, for scripts/bench/layout.mjs to look
// at: names of one letter or eighty, names without a space to break at, long
// paths and branches, one agent with every badge there is, and none, one or a
// hundred of everything in the sidebar. Only the build that script makes has
// it, in place of `@/data`. The page's query picks:
// `?names=short`, `long` or `unbroken` changes what everything is called, and
// `?many=0`, `1` or `100` how much of it there is, and `?scenario=first_run`
// starts from that sample setup instead.
//
// The names change on their way to the app and back again on their way to the
// source, so the sample data never knows, and every list, dialog and card
// shows the same long name for the same thing.

import type { Agent, AttentionEvent, LowDisk, ProjectCommand } from "@maxhq/shared/bindings";
import type { Entity } from "@maxhq/shared/fleet/wire";
import { DEVBOX, DEVBOX_LINK, MAC, seed } from "@maxhq/shared/data/mock-view";
import type { DataSource } from "@maxhq/shared/data/source";
import { SAMPLE_NAME } from "@maxhq/shared/tour/sample";
import { DEFAULT_INBOX } from "@maxhq/shared/view/inbox";

import { mockSource } from "../data/mock-source";
import { gate, watch } from "../sidebar/run-gate-testing";
import { BADGED, stress } from "./stress-views";

export type { DataSource } from "@maxhq/shared/data/source";

type Names = "usual" | "short" | "long" | "unbroken";

const query = new URLSearchParams(location.search);
const NAMES = (query.get("names") ?? "usual") as Names;
const MANY = query.has("many") ? Number(query.get("many")) : null;
const SCENARIO = query.get("scenario") ?? undefined;

/** How long a long name is. */
const LONG = 80;

const pick = <T>(list: readonly T[], n: number): T => list[n % list.length] as T;

const hash = (text: string): number =>
	[...text].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 7);

// Names -----------------------------------------------------------------------

const TAILS = [
	"with every step the signing and notarizing jobs need before the public build",
	"for the customers who still run last year's version on their own servers",
	"so the numbers in the weekly report match what the meter in the header says",
	"and everything that has to be checked again once the migration is through",
];

const text = (name: string): string => {
	if (NAMES === "short") return name.slice(0, 1);
	const long = `${name} ${pick(TAILS, hash(name))}`.slice(0, LONG).trimEnd();
	return NAMES === "long"
		? long
		: long.replace(/[^\p{L}\p{N}]+(.)?/gu, (_, next = "") => next.toUpperCase());
};

const slug = (name: string): string =>
	NAMES === "short"
		? name.slice(0, 1)
		: `${name}-${pick(TAILS, hash(name)).replace(/[^a-z]+/g, "-")}`.slice(0, LONG - 6);

const branch = (name: string): string =>
	NAMES === "short" ? name.slice(0, 1) : `feature/customer-requests/${slug(name)}`;

// The folder it ends in and a file's name say the most, so both get long, and
// so does the way there.
const path = (name: string): string => {
	// The first tour knows the folder it made by its path.
	if (name.endsWith(`/${SAMPLE_NAME}`)) return name;
	const parts = name.split("/");
	const last = parts.pop() ?? "";
	const [, base = last, extension = ""] = /^(.+?)(\.[a-z0-9.]+)?$/i.exec(last) ?? [];
	if (NAMES === "short")
		return [...parts.map((part) => part.slice(0, 1)), `${base.slice(0, 1)}${extension}`].join(
			"/"
		);
	return [
		...parts,
		"packages-shared-by-every-app",
		"a-folder-someone-named-in-a-hurry",
		`${base}-for-the-week-and-the-five-hour-window${extension}`,
	].join("/");
};

const repo = (name: string): string =>
	name
		.split("/")
		.map((part, n) => (n === 0 && part.includes(".") ? part : slug(part)))
		.join("/");

const email = (name: string): string =>
	NAMES === "short"
		? "a@b.co"
		: name.replace("@", ".with.a.very.long.name@mail.customer-success.");

const command = (name: string): string =>
	NAMES === "short"
		? "ls"
		: `${name} --workspace --all-targets --config target/release/build/settings-for-every-machine.toml -- --nocapture`;

// What each field holds, whatever it's a part of.
const FIELDS: Readonly<Record<string, (name: string) => string>> = {
	title: text,
	agent_title: text,
	summary: text,
	organization: text,
	ended_with: text,
	workflow: text,
	environment: slug,
	instance: slug,
	branch,
	head: branch,
	base: branch,
	ref_name: branch,
	email,
	path,
	old_path: path,
	config_dir: path,
	repo,
	command,
};

// A `name` can also be a tool or a kind the app knows by it, so only these change.
const NAMED: Readonly<Record<string, (name: string) => string>> = {
	device: slug,
	device_link: slug,
	project: text,
	network: slug,
	acp_agent: text,
	phone: text,
};

const shown = new Map<string, string>();
const real = new Map<string, string>();

const rename = (field: string, change: (name: string) => string, name: string): string => {
	if (name === "") return name;
	const key = `${field}\n${name}`;
	const held = shown.get(key);
	if (held !== undefined) return held;
	let next = change(name);
	// One letter for many names, so the ones after the first get a number.
	for (let n = 2; real.has(next) && real.get(next) !== name; n++) next = `${change(name)}${n}`;
	shown.set(key, next);
	real.set(next, name);
	return next;
};

const isPlain = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" &&
	value !== null &&
	[Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null);

/** The same data under its other names. */
const toApp = <T>(value: T): T => {
	if (NAMES === "usual") return value;
	if (Array.isArray(value)) return value.map(toApp) as T;
	if (!isPlain(value)) return value;
	const named = NAMED[String(value.entity)];
	const asked = value.kind === "question";
	return Object.fromEntries(
		Object.entries(value).map(([field, held]) => {
			const change =
				field === "name" ? named : asked && field === "label" ? text : FIELDS[field];
			if (typeof held === "string" && change) return [field, rename(field, change, held)];
			return [field, toApp(held)];
		})
	) as T;
};

/** The same data under the names the sample data has. */
const toSource = <T>(value: T): T => {
	if (NAMES === "usual") return value;
	if (typeof value === "string") return (real.get(value) ?? value) as T;
	if (Array.isArray(value)) return value.map(toSource) as T;
	if (!isPlain(value)) return value;
	return Object.fromEntries(
		Object.entries(value).map(([field, held]) => [field, toSource(held)])
	) as T;
};

type Call = (...args: unknown[]) => unknown;

const renamed = (source: DataSource): DataSource =>
	new Proxy(source, {
		get: (target, key) => {
			const held = Reflect.get(target, key) as unknown;
			if (typeof held !== "function") return held;
			return (...args: unknown[]) => {
				const answer = (held as Call)(
					...args.map((arg) =>
						typeof arg === "function"
							? (...sent: unknown[]) => (arg as Call)(...sent.map(toApp))
							: toSource(arg)
					)
				);
				return answer instanceof Promise ? answer.then(toApp) : answer;
			};
		},
	});

// How much there is ----------------------------------------------------------

type Of<K extends Entity["entity"]> = Extract<Entity, { entity: K }>;

const all = <K extends Entity["entity"]>(entities: readonly Entity[], kind: K): Of<K>[] =>
	entities.filter((e): e is Of<K> => e.entity === kind);

// The commands you saved for a project, one of them with a name as long as a name gets.
const COMMANDS: readonly ProjectCommand[] = [
	{ name: text("Test"), command: "pnpm test", key: null },
	{ name: "Dev server", command: "pnpm dev", keeps_running: true, key: null },
	{ name: "Lint", command: "pnpm lint", key: null },
];

const lowDisk = (level: LowDisk["level"], at: string | null): LowDisk => ({
	at,
	level,
	free: level === "full" ? 812_000_000 : 9_400_000_000,
	total: 994_000_000_000,
	alerted_at: Date.now() - 20 * 60_000,
});

// One agent with all an agent can have at once, on a device whose disks run
// short, and two runs that wait for you.
const badged = (entities: readonly Entity[]): Entity[] => {
	const pulls = all(entities, "agent").flatMap((agent) => agent.pulls ?? []);
	const kept = all(entities, "project_settings");
	return [
		...entities
			.filter((e) => e.entity !== "project_settings" || e.device !== MAC)
			.map((e): Entity => {
				if (e.entity === "device" && e.id === DEVBOX)
					return {
						...e,
						low_disks: [lowDisk("full", null), lowDisk("low", "Incus pool agents")],
					};
				return e.entity === "agent" && e.id === BADGED
					? {
							...e,
							branch: "release-checklist",
							model: "claude-opus-4-5",
							pulls: pulls.slice(0, 3),
							context: { used_tokens: 987_654, window_tokens: 1_000_000 },
							inbox: { ...(e.inbox ?? DEFAULT_INBOX), notify: "nothing" },
							worktree: {
								path: "/Users/me/.maxhq/worktrees/MaxHQ/release-checklist",
								repo: "/Users/me/Code/Github/Multi/MaxAIManager",
								setup: null,
							},
						}
					: e;
			}),
		...all(entities, "project").map((project): Entity => {
			const set = kept.find((e) => e.device === MAC && e.project === project.id);
			return {
				entity: "project_settings",
				project: project.id,
				device: MAC,
				resume_on_restart: true,
				ignored_ports: [],
				git_author: null,
				...set,
				commands: [...COMMANDS],
			};
		}),
		{ entity: "run_gate", ...gate({ since: Date.now() - 12 * 60_000 }) },
		{ entity: "run_gate_watch", ...watch({ device: DEVBOX }) },
	];
};

const STATES: readonly Agent["activity"][] = [
	{ state: "busy" },
	{ state: "idle" },
	{ state: "done_unread" },
	{ state: "error", reason: "exited with status 1" },
	{ state: "paused", reason: "by_you" },
];

const hundred = (entities: readonly Entity[]): Entity[] => {
	const now = Date.now();
	const box = all(entities, "device").find((e) => e.id === DEVBOX)!;
	const link = all(entities, "device_link").find((e) => e.id === DEVBOX_LINK)!;
	const [project] = all(entities, "project");
	const count = (length: number) => Array.from({ length }, (_, n) => n);
	return [
		...entities,
		...count(100).flatMap((n): Entity[] => [
			{ ...project!, id: `many-project-${n}`, name: `Project ${n}` },
			{
				entity: "workspace",
				id: `many-workspace-${n}`,
				project: `many-project-${n}`,
				device: n % 2 === 0 ? MAC : DEVBOX,
				location: { type: "folder", path: `/Users/me/code/project-${n}` },
			},
			{ ...box, id: `many-device-${n}`, name: `server-${n}` },
			{ ...link, id: `many-link-${n}`, name: `server-${n}`, device: `many-device-${n}` },
			{
				entity: "agent",
				...seed(now, {
					id: `many-agent-${n}`,
					workspace: n < 50 ? "ws-mac-maxhq" : `many-workspace-${n}`,
					title: `Agent ${n}`,
					control: "held",
					activity: pick(STATES, n),
					last_activity_at: now - n * 3_600_000,
				}),
			},
			...(n < 30
				? [
						{
							entity: "attention",
							id: `many-attention-${n}`,
							agent: `many-agent-${n}`,
							kind: "question",
							summary: `Question ${n}`,
							options: [],
							accepts_text: true,
							created_at: now - n * 60_000,
							expires_at: null,
						} satisfies AttentionEvent & { entity: "attention" },
					]
				: []),
		]),
	];
};

// With none, a first start: this computer and nothing else. With one, its
// first agent beside that.
const few = (entities: readonly Entity[], agents: number): Entity[] => {
	const kept = all(entities, "agent")
		.filter((e) => e.id === BADGED)
		.slice(0, agents);
	const home = new Set(kept.map((e) => e.workspace));
	const places = all(entities, "workspace").filter((e) => home.has(e.id));
	const projects = new Set(places.map((e) => e.project));
	return entities.filter((e) => {
		switch (e.entity) {
			case "device":
			case "device_settings":
				return "id" in e ? e.id === MAC : e.device === MAC;
			case "device_link":
			case "account":
				return e.device === MAC;
			case "agent":
				return kept.includes(e);
			case "attention":
				return kept.some((agent) => agent.id === e.agent);
			case "workspace":
				return home.has(e.id);
			case "project":
				return projects.has(e.id);
			default:
				return false;
		}
	});
};

const amount = (entities: readonly Entity[]): readonly Entity[] => {
	if (SCENARIO !== undefined) return entities;
	if (MANY === null) return badged(entities);
	return MANY > 1 ? hundred(badged(entities)) : few(badged(entities), MANY);
};

/** The hard day, as the source of the app's data. */
export const createSource = (): DataSource => {
	Object.assign(window, { stress });
	const base = mockSource({
		tick: false,
		...(SCENARIO === undefined ? {} : { scenario: SCENARIO, stepMs: 20 }),
	});
	return renamed({
		...base,
		snapshot: async () => {
			const taken = await base.snapshot();
			return {
				...taken,
				entities: amount(taken.entities as Entity[]) as typeof taken.entities,
			};
		},
	});
};
