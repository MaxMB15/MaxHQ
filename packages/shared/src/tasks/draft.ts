// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem
// Portions copyright (c) 2026 T3 Tools Inc., see THIRD_PARTY_NOTICES

// Adapted from MIT-licensed code, see THIRD_PARTY_NOTICES: the scheduled task
// form's rules and the webhook limits. The draft is the task
// editor's form; it turns into a `Task` and back. MaxHQ saves the whole task,
// so there is no "only send changed filters" step, the target is an agent
// or a new agent's spec instead of a project and model, GitHub and GitLab
// events join the triggers and take the same rules, and the daily cap, the
// free text a prompt may hold, a run at one moment and the check before a run
// are new.

import { t } from "../i18n";

import {
	type AgentId,
	CHECK_MINUTES,
	type DeviceId,
	type Filter,
	type FilterTest,
	GITLAB_STRUCTURAL_KEYS,
	type HookRules,
	MAX_CHECK_MINUTES,
	type PermissionMode,
	STRUCTURAL_KEYS,
	STRUCTURAL_SUFFIXES,
	type Task,
	type TaskCheck,
	type TaskId,
	type TaskTarget,
	type Timestamp,
	type Trigger,
	type Weekday,
} from "../bindings";
import { clockGap, dayOf, momentOn, parseTime, timeOfDay } from "../lib/zoned-time";
import {
	type Choices,
	emptyChoices,
	planStart,
	projectOptions,
	resolve,
	workspaceOptions,
} from "../new-agent/spec";
import { MODE_LABEL, startingMode, vendorHasMode } from "../settings/permission";
import type { ViewState } from "../view/replica";
import { deviceName } from "../view/select";

/** The longest "Skip requests older than", a day in minutes. */
export const MAX_AGE_MINUTES = 24 * 60;
/** The most filters a task takes. */
export const MAX_FILTERS = 16;
/** A coalesce window's shortest and longest, in seconds, and the default. */
export const COALESCE_SECS = { min: 10, max: 3600, default: 120 } as const;
/**
 * How long a window that restarts waits at most, in seconds, when the task
 * doesn't say, and the most it may say.
 */
export const MAX_WAIT_SECS = { default: 2 * 60 * 60, max: 24 * 60 * 60 } as const;

/** The prompt a new webhook task starts with. */
export const DEFAULT_HOOK_PROMPT = "Handle this webhook:\n{{body}}";
/** The prompt a new GitHub events task starts with. */
export const DEFAULT_GITHUB_PROMPT = "Handle this GitHub event:\n{{body}}";
/** The prompt a new GitLab events task starts with. */
export const DEFAULT_GITLAB_PROMPT = "Handle this GitLab event:\n{{body}}";

/**
 * The GitLab event kinds a task can watch, by GitLab's `object_kind`, in the
 * order the editor shows them.
 */
export const GITLAB_KINDS = [
	"push",
	"merge_request",
	"note",
	"issue",
	"pipeline",
	"tag_push",
	"release",
] as const;

/** The roles a GitLab events task with the rule on runs for. */
export const GITLAB_PROJECT_PEOPLE = ["OWNER", "MAINTAINER", "DEVELOPER"];

/** GitHub's signature, which most senders copy. */
export const SIGNATURE_DEFAULTS = {
	header: "x-hub-signature-256",
	encoding: "hex",
	prefix: "sha256=",
} as const;

/** The days, Monday first, as the toggles show them. */
export const WEEKDAYS: readonly { readonly day: Weekday; readonly label: string }[] = [
	{
		day: "monday",
		get label() {
			return t("Mon");
		},
	},
	{
		day: "tuesday",
		get label() {
			return t("Tue");
		},
	},
	{
		day: "wednesday",
		get label() {
			return t("Wed");
		},
	},
	{
		day: "thursday",
		get label() {
			return t("Thu");
		},
	},
	{
		day: "friday",
		get label() {
			return t("Fri");
		},
	},
	{
		day: "saturday",
		get label() {
			return t("Sat");
		},
	},
	{
		day: "sunday",
		get label() {
			return t("Sun");
		},
	},
];

const WORKDAYS: readonly Weekday[] = ["monday", "tuesday", "wednesday", "thursday", "friday"];

/** How a filter tests its value. */
export type FilterOp = FilterTest["op"];

/** The tests a filter row offers, in the words the row shows. */
export const FILTER_OPS: readonly { readonly op: FilterOp; readonly label: string }[] = [
	{
		op: "equals",
		get label() {
			return t("equals");
		},
	},
	{
		op: "not_equals",
		get label() {
			return t("does not equal");
		},
	},
	{
		op: "in",
		get label() {
			return t("is one of");
		},
	},
	{
		op: "starts_with",
		get label() {
			return t("starts with");
		},
	},
	{
		op: "exists",
		get label() {
			return t("exists");
		},
	},
];

/**
 * One editable filter row. `in` takes a comma-separated list, which is
 * lossless because list values can't contain commas; `exists` ignores the
 * value.
 */
export type FilterDraft = {
	/** Stable row identity for the form; never saved. */
	readonly id: string;
	readonly path: string;
	readonly op: FilterOp;
	readonly value: string;
};

let lastFilterId = 0;
const nextFilterId = () => `filter-${++lastFilterId}`;

/** A blank filter row. */
export const emptyFilter = (): FilterDraft => ({
	id: nextFilterId(),
	path: "",
	op: "equals",
	value: "",
});

/** The rows for a task's filters. */
export const filterDrafts = (filters: readonly Filter[]): FilterDraft[] =>
	filters.map(({ path, test }) => ({
		id: nextFilterId(),
		path,
		op: test.op,
		value: test.op === "exists" ? "" : test.op === "in" ? test.values.join(", ") : test.value,
	}));

/** `filters` with the row at `index` changed to `filter`, or gone when it's null. */
export const withFilter = (
	filters: readonly FilterDraft[],
	index: number,
	filter: FilterDraft | null
): FilterDraft[] =>
	filter
		? filters.map((f, i) => (i === index ? filter : f))
		: filters.filter((_, i) => i !== index);

const FILTER_PATH = /^(body|headers|query)(\.|$)/;

/** The filters the rows describe, or why one of them can't be saved. */
export const parseFilters = (
	drafts: readonly FilterDraft[]
): { readonly filters: Filter[] } | { readonly error: string } => {
	if (drafts.length > MAX_FILTERS)
		return { error: t("Use at most {{MAX_FILTERS}} filters.", { MAX_FILTERS: MAX_FILTERS }) };
	const filters: Filter[] = [];
	for (const [index, draft] of drafts.entries()) {
		const path = draft.path.trim();
		const values = draft.value
			.split(",")
			.map((item) => item.trim())
			.filter((item) => item !== "");
		const test: FilterTest =
			draft.op === "exists"
				? { op: "exists" }
				: draft.op === "in"
					? { op: "in", values }
					: { op: draft.op, value: draft.value };
		const valid =
			FILTER_PATH.test(path) &&
			(test.op === "exists" ||
				(test.op === "in" ? test.values.length > 0 : test.value !== ""));
		if (!valid) {
			const needs =
				draft.op === "exists"
					? "."
					: draft.op === "in"
						? t(", and at least one value.")
						: t(", and a value.");
			return {
				error: t(
					"Filter {{index___1}} needs a path under body, headers or query{{needs}}",
					{ index___1: index + 1, needs: needs }
				),
			};
		}
		filters.push({ path, test });
	}
	return { filters };
};

/**
 * Whether a replay or coalesce key is a template `maxd` can fill: at least
 * one placeholder, unless `constant` allows plain text, and no stray
 * braces. A coalesce key without one, such as `all`, is one window for
 * every request.
 */
export const isKeyTemplate = (template: string, constant = false): boolean => {
	const placeholders = /\{\{\s*(?:(?:body|headers|query)(?:\.[^{}.\s]+)*|request)\s*\}\}/g;
	const matches = [...template.matchAll(placeholders)];
	const remainder = template.replace(placeholders, "");
	return (
		(constant || matches.length > 0) && !remainder.includes("{{") && !remainder.includes("}}")
	);
};

/** A placeholder a prompt uses, and whether it names free text. */
export type PromptField = {
	readonly expression: string;
	/**
	 * Whether whoever sent the request wrote it, such as a title or a
	 * comment, so it fills in only when the task allows it.
	 */
	readonly free: boolean;
};

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;

/** The key an expression ends on: its last segment that isn't a list index, without `[]`. */
const lastKey = (expression: string): string =>
	expression
		.split(".")
		.reverse()
		.map((segment) => segment.replace(/(\[\])+$/, ""))
		.find((segment) => !/^\d+$/.test(segment)) ?? "";

/** The forge a task's events come from, or null for a plain webhook. */
export type EventSource = "github" | "gitlab" | null;

/** The forge the events of a task of `kind` come from. */
export const eventsOf = (kind: TriggerKind): EventSource =>
	kind === "github_events" ? "github" : kind === "gitlab_events" ? "gitlab" : null;

const structuralKey = (key: string, events: "github" | "gitlab"): boolean =>
	(
		(events === "github" ? STRUCTURAL_KEYS : GITLAB_STRUCTURAL_KEYS) as readonly string[]
	).includes(key) || STRUCTURAL_SUFFIXES.some((end) => key.endsWith(end));

/**
 * Whether `expression` names free text, as `maxd` decides: all of any
 * webhook's request but a forge's event's, and of that the whole request,
 * all its headers or query, and any of the body but its structural keys.
 * A forge's event's whole body fills in its structural parts.
 */
export const isFreeText = (expression: string, events: EventSource): boolean => {
	if (!events) return true;
	const dot = expression.indexOf(".");
	if (dot < 0) return expression !== "body";
	const head = expression.slice(0, dot);
	if (head === "headers" || head === "query") return false;
	if (head === "body") return !structuralKey(lastKey(expression), events);
	return true;
};

/** The placeholders `prompt` uses, each once, in the order they come. */
export const promptFields = (prompt: string, events: EventSource): PromptField[] => {
	const seen = new Set<string>();
	for (const match of prompt.matchAll(PLACEHOLDER)) {
		const expression = (match[1] ?? "").trim();
		if (expression) seen.add(expression);
	}
	return [...seen].map((expression) => ({ expression, free: isFreeText(expression, events) }));
};

/**
 * The free text a prompt may hold with `expression` allowed or not. A list
 * from before the choice, null, starts from none.
 */
export const allowField = (
	fields: readonly string[] | null,
	expression: string,
	on: boolean
): string[] => {
	const allowed = fields ?? [];
	return on ? [...allowed, expression] : allowed.filter((f) => f !== expression);
};

/** Blank is "no limit", null; undefined means the text isn't a valid number. */
const parseLimit = (text: string, min: number, max: number): number | null | undefined => {
	const value = text.trim();
	if (value === "") return null;
	const number = Number(value);
	return Number.isInteger(number) && number >= min && number <= max ? number : undefined;
};

/** What makes the draft's task run. */
export type TriggerKind = Trigger["type"];

/** What sets a task off, as the picker offers it: a timer, or something from outside. */
export type TriggerSource = "timer" | Exclude<TriggerKind, "once" | "every" | "at">;

/** The picker's choices, in its order. */
export const TRIGGER_SOURCES: readonly {
	readonly kind: TriggerSource;
	readonly label: string;
}[] = [
	{
		kind: "timer",
		get label() {
			return t("On a timer");
		},
	},
	{
		kind: "hook",
		get label() {
			return t("Webhook");
		},
	},
	{
		kind: "github_events",
		get label() {
			return t("GitHub events");
		},
	},
	{
		kind: "gitlab_events",
		get label() {
			return t("GitLab events");
		},
	},
];

/** Whether a timer runs a task once or again and again, as the editor asks first. */
export type TimerChoice = "once" | "repeat";

/** The two, as the switch under the picker shows them. */
export const TIMER_CHOICES: readonly { readonly value: TimerChoice; readonly label: string }[] = [
	{
		value: "once",
		get label() {
			return t("Once");
		},
	},
	{
		value: "repeat",
		get label() {
			return t("Repeat");
		},
	},
];

/** How a task that repeats does. */
export type RepeatKind = "every" | "at";

/** The ways to repeat, as the switch under "Repeat" shows them. */
export const REPEATS: readonly { readonly value: RepeatKind; readonly label: string }[] = [
	{
		value: "every",
		get label() {
			return t("Every few minutes");
		},
	},
	{
		value: "at",
		get label() {
			return t("At set times");
		},
	},
];

/** Whether a task of `kind` takes requests, a webhook's or a forge's events. */
export const takesRequests = (kind: TriggerKind): boolean =>
	kind === "hook" || kind === "github_events" || kind === "gitlab_events";

/** The picker's choice for a task of `kind`. */
export const sourceOf = (kind: TriggerKind): TriggerSource =>
	kind === "once" || kind === "every" || kind === "at" ? "timer" : kind;

/** The kind a task repeats as until you pick: the one it was saved with, or every few minutes. */
const repeatOf = (draft: TaskDraft): RepeatKind =>
	draft.saved?.trigger.type === "at" ? "at" : "every";

/**
 * The change to the draft that picking what sets it off makes. A timer
 * starts out repeating. A webhook or a forge's events bring a prompt of
 * their own, and a time you pick anew is on this device's clock.
 */
export const kindPatch = (
	draft: TaskDraft,
	picked: TriggerSource | TimerChoice | RepeatKind
): Pick<TaskDraft, "kind" | "prompt" | "zone"> => {
	const saved = draft.saved?.trigger;
	const repeats = draft.kind === "every" || draft.kind === "at";
	const fits = repeats || (picked === "timer" && draft.kind === "once");
	const kind: TriggerKind =
		picked !== "repeat" && picked !== "timer" ? picked : fits ? draft.kind : repeatOf(draft);
	return {
		kind,
		prompt: promptFor(kind, draft.prompt),
		zone: kind === "at" && saved?.type === "at" ? saved.zone : localZone(),
	};
};

/** `set` with `item` in it, or without it when `on` is false, such as a day or an event. */
export const toggled = <T>(set: ReadonlySet<T>, item: T, on: boolean): Set<T> => {
	const next = new Set(set);
	if (on) next.add(item);
	else next.delete(item);
	return next;
};

/** The editor's form. Numbers stay text until the save, so a field can be blank. */
export type TaskDraft = {
	/** The task being edited, or null for a new one. */
	readonly saved: Task | null;
	readonly name: string;
	readonly prompt: string;
	readonly kind: TriggerKind;
	readonly minutes: string;
	/** The day a task that runs once does, "YYYY-MM-DD" in `zone`. */
	readonly onceDay: string;
	/** Its time, "HH:MM" in `zone`. */
	readonly onceTime: string;
	/** Whether a command runs before each run, to see if there's work. */
	readonly checks: boolean;
	/** That command. */
	readonly check: string;
	/** How long it may take. */
	readonly checkMinutes: string;
	/** "HH:MM", for a task that repeats at set times. */
	readonly time: string;
	/** None and all seven both mean every day. */
	readonly days: ReadonlySet<Weekday>;
	readonly zone: string;
	readonly signed: boolean;
	readonly header: string;
	readonly encoding: "hex" | "base64";
	readonly prefix: string;
	/** Write-only: empty keeps the secret the device holds. */
	readonly secret: string;
	/** Whether the hook holds requests while its target's device is offline. */
	readonly hold: boolean;
	readonly filters: readonly FilterDraft[];
	readonly replayKey: string;
	readonly coalesceKey: string;
	readonly coalesceSecs: string;
	/** Whether each request restarts the coalesce window. */
	readonly coalesceRestart: boolean;
	/** Blank waits the default longest. */
	readonly coalesceMaxSecs: string;
	readonly maxAge: string;
	/** Empty means no cap. */
	readonly dailyRuns: string;
	/**
	 * The free text fields the prompt may hold. Null, from a task made
	 * before the list, fills in every field framed on a webhook and none on
	 * GitHub events.
	 */
	readonly fields: readonly string[] | null;
	/**
	 * Whether GitHub events run the task only for its repo's people, or
	 * GitLab events only for its project's.
	 */
	readonly repoPeople: boolean;
	readonly repo: string;
	/** The GitLab project, as its host and path, such as `gitlab.com/group/app`. */
	readonly project: string;
	readonly events: ReadonlySet<string>;
	readonly target: "agent" | "new";
	/** The agent an "agent" target reaches. */
	readonly agent: AgentId | null;
	/** Whether each run starts the agent on a fresh session, for an "agent" target. */
	readonly fresh: boolean;
	/** The new agent's device, login and place, as the new agent form picks them. */
	readonly choices: Choices;
};

/** The author associations a GitHub events task with the rule on runs for. */
const REPO_PEOPLE = ["OWNER", "MEMBER", "COLLABORATOR"];

/** The zone this device's clock is in, such as `Europe/Amsterdam`. */
export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A task's time of day and the days it runs on, as one clock shows them. */
export type DayTime = {
	/** "HH:MM". */
	readonly time: string;
	/** None and all seven both mean every day. */
	readonly days: ReadonlySet<Weekday>;
};

const DAY_MINUTES = 24 * 60;

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * `at`, kept on the clocks in `from`, as the clocks in `to` show it: the
 * time moves by how far apart they are, and the days with it when that
 * crosses midnight. Both clocks are read at `now`, so there and back gives
 * `at` as it was. A time that isn't one stays as it is.
 */
export const onClock = (at: DayTime, from: string, to: string, now: Date): DayTime => {
	const parsed = parseTime(at.time);
	const gap = clockGap(from, to, now);
	if (!parsed || gap === 0) return { time: at.time, days: at.days };
	const minutes = parsed.hour * 60 + parsed.minute + gap;
	const moved = Math.floor(minutes / DAY_MINUTES);
	const time = minutes - moved * DAY_MINUTES;
	const order = WEEKDAYS.map((w) => w.day);
	const shift = (day: Weekday) => {
		const index = order.indexOf(day) + moved;
		return order[((index % order.length) + order.length) % order.length] ?? day;
	};
	return {
		time: `${pad(Math.floor(time / 60))}:${pad(time % 60)}`,
		days: new Set([...at.days].map(shift)),
	};
};

/** A moment as the draft's day and time fields hold it. */
const onceFields = (at: Date, zone: string): Pick<TaskDraft, "onceDay" | "onceTime"> => ({
	onceDay: dayOf(at, zone),
	onceTime: timeOfDay(at, zone),
});

const HOUR = 3_600_000;

/** The next whole hour that's at least half an hour away. */
const nextHour = (): Date => new Date(Math.ceil((Date.now() + HOUR / 2) / HOUR) * HOUR);

/**
 * A blank draft, with the defaults: every 15 minutes, 09:00 on workdays, or
 * once at the next whole hour.
 */
export const emptyDraft = (zone: string = localZone()): TaskDraft => ({
	saved: null,
	name: "",
	prompt: "",
	kind: "every",
	minutes: "15",
	...onceFields(nextHour(), zone),
	checks: false,
	check: "",
	checkMinutes: String(CHECK_MINUTES),
	time: "09:00",
	days: new Set(WORKDAYS),
	zone,
	signed: false,
	...SIGNATURE_DEFAULTS,
	secret: "",
	hold: false,
	filters: [],
	replayKey: "",
	coalesceKey: "",
	coalesceSecs: "",
	coalesceRestart: false,
	coalesceMaxSecs: "",
	maxAge: "",
	dailyRuns: "",
	fields: [],
	repoPeople: true,
	repo: "",
	project: "",
	events: new Set(),
	target: "new",
	agent: null,
	fresh: false,
	choices: emptyChoices(),
});

/**
 * A blank draft for a task made while you look at `device`: its agent runs
 * there, in the first project with a checkout on it, or in a folder.
 */
export const draftOn = (view: ViewState, device: DeviceId | null): TaskDraft => {
	const draft = emptyDraft();
	if (device === null) return draft;
	const places = projectOptions(view).flatMap(({ value: project }) =>
		workspaceOptions(view, project)
			.filter(({ value }) => view.tables.workspace.get(value)?.device === device)
			.map(({ value: workspace }) => ({ project, workspace }))
	);
	return {
		...draft,
		choices: {
			...draft.choices,
			...(places[0] ?? { place: "folder" }),
			device,
		},
	};
};

// What a task's agent runs in where the device's default is Full access:
// the first of these its CLI has.
const TASK_MODES: readonly PermissionMode[] = ["auto", "accept_edits", "ask"];

/**
 * The choices for a task's new agent, ready to show and to send. A task runs
 * with no one watching, and a webhook's request can come from anyone, so it
 * never takes Full access from the device's default, only from your pick.
 */
export const taskChoices = (view: ViewState, choices: Choices): Choices => {
	if (choices.mode !== null) return choices;
	const { mode, account } = resolve(view, choices);
	if (mode !== "full_access" || !account) return choices;
	const narrower = TASK_MODES.find((each) => vendorHasMode(account.vendor, each, account.acp));
	return { ...choices, mode: narrower ?? "ask" };
};

/** Says that a task leaves its device's Full access alone, until you pick a mode. */
export const taskModeNote = (view: ViewState, choices: Choices): string | null => {
	const { mode, device } = resolve(view, taskChoices(view, choices));
	if (choices.mode !== null || !device || resolve(view, choices).mode === mode) return null;
	return t(
		"{{device}} starts agents in Full access. A task starts in {{mode}} until you pick another.",
		{
			device: deviceName(view, device),
			mode: MODE_LABEL[mode],
		}
	);
};

const DEFAULT_PROMPTS = [DEFAULT_HOOK_PROMPT, DEFAULT_GITHUB_PROMPT, DEFAULT_GITLAB_PROMPT];

/**
 * The prompt to show when you switch triggers: the template default for a
 * webhook or a forge's events while the prompt is empty or still another
 * default.
 */
export const promptFor = (kind: TriggerKind, prompt: string): string => {
	if (prompt.trim() !== "" && !DEFAULT_PROMPTS.includes(prompt)) return prompt;
	if (kind === "hook") return DEFAULT_HOOK_PROMPT;
	if (kind === "github_events") return DEFAULT_GITHUB_PROMPT;
	if (kind === "gitlab_events") return DEFAULT_GITLAB_PROMPT;
	return "";
};

const rulesOf = (trigger: Trigger): HookRules | null =>
	trigger.type === "hook" || trigger.type === "github_events" || trigger.type === "gitlab_events"
		? trigger.rules
		: null;

/** A GitLab project's value in the draft: its host and path. */
export const gitlabProjectValue = (host: string, path: string): string => `${host}/${path}`;

/** The host and path a GitLab project's value names, or null for none. */
export const gitlabProjectOf = (
	value: string
): { readonly host: string; readonly path: string } | null => {
	const slash = value.indexOf("/");
	if (slash <= 0) return null;
	const path = value.slice(slash + 1);
	return path.includes("/") ? { host: value.slice(0, slash), path } : null;
};

/** The draft for editing a saved task. */
export const taskToDraft = (view: ViewState, task: Task, zone: string = localZone()): TaskDraft => {
	const { trigger, target } = task;
	const rules = rulesOf(trigger);
	const signature = trigger.type === "hook" ? trigger.signature : null;
	const spec = target.type === "new" ? target.spec : null;
	const workspace =
		spec?.place.type === "workspace"
			? view.tables.workspace.get(spec.place.workspace)
			: undefined;
	return {
		...emptyDraft(zone),
		saved: task,
		name: task.name,
		prompt: task.prompt,
		kind: trigger.type,
		minutes: trigger.type === "every" ? String(trigger.minutes) : "15",
		...(trigger.type === "once" ? onceFields(new Date(trigger.at), zone) : {}),
		checks: task.check != null,
		check: task.check?.command ?? "",
		checkMinutes: String(task.check?.minutes ?? CHECK_MINUTES),
		time:
			trigger.type === "at"
				? `${pad(trigger.time.hour)}:${pad(trigger.time.minute)}`
				: "09:00",
		days:
			trigger.type === "at"
				? new Set(trigger.days.length > 0 ? trigger.days : WEEKDAYS.map((w) => w.day))
				: new Set(WORKDAYS),
		zone: trigger.type === "at" ? trigger.zone : zone,
		...(signature
			? {
					signed: true,
					header: signature.header,
					encoding: signature.encoding,
					prefix: signature.prefix,
				}
			: { signed: false, ...SIGNATURE_DEFAULTS }),
		hold: trigger.type === "hook" && trigger.hold,
		filters: filterDrafts(rules?.filters ?? []),
		replayKey: rules?.replay_key ?? "",
		coalesceKey: rules?.coalesce_key ?? "",
		coalesceSecs: rules?.coalesce_secs != null ? String(rules.coalesce_secs) : "",
		coalesceRestart: rules?.coalesce_restart ?? false,
		coalesceMaxSecs: rules?.coalesce_max_secs != null ? String(rules.coalesce_max_secs) : "",
		maxAge: rules?.max_age_minutes != null ? String(rules.max_age_minutes) : "",
		dailyRuns: rules?.daily_runs != null ? String(rules.daily_runs) : "",
		fields: rules?.fields ?? null,
		// A saved forge task keeps what it has, so one from before the rule
		// stays open to anyone. Any other task becoming one starts with it on.
		repoPeople:
			trigger.type === "github_events" || trigger.type === "gitlab_events"
				? (rules?.authors ?? []).length > 0
				: true,
		repo: trigger.type === "github_events" ? trigger.repo : "",
		project:
			trigger.type === "gitlab_events"
				? gitlabProjectValue(trigger.host, trigger.project)
				: "",
		events: new Set(
			trigger.type === "github_events" || trigger.type === "gitlab_events"
				? trigger.events
				: []
		),
		target: target.type,
		agent: target.type === "agent" ? target.agent : null,
		fresh: target.type === "agent" && target.fresh === true,
		choices: spec
			? {
					...emptyChoices(workspace?.project ?? null),
					place: spec.place.type === "folder" ? "folder" : "project",
					workspace: workspace?.id ?? null,
					device: target.device,
					path: spec.place.type === "folder" ? spec.place.path : "",
					account: spec.account,
					model: spec.model,
					// One without a mode runs in the device's, which the editor
					// shows as it is rather than changing it unseen.
					mode: spec.permission ?? startingMode(view, target.device, spec.vendor),
				}
			: emptyChoices(),
	};
};

/** Why the webhook's or a forge's events rules can't be saved, if they can't. */
export const rulesErrors = (draft: TaskDraft): string[] => {
	if (!takesRequests(draft.kind)) return [];
	const errors: string[] = [];
	if (parseLimit(draft.maxAge, 1, MAX_AGE_MINUTES) === undefined)
		errors.push(
			t(
				"Skip requests older than takes whole minutes from 1 to {{MAX_AGE_MINUTES}}, or blank.",
				{ MAX_AGE_MINUTES: MAX_AGE_MINUTES }
			)
		);
	const replay = draft.replayKey.trim();
	if (replay && !isKeyTemplate(replay))
		errors.push(t("Replay key needs a placeholder such as {{body.id}}."));
	const coalesce = draft.coalesceKey.trim();
	if (coalesce && !isKeyTemplate(coalesce, true))
		errors.push(t("Coalesce key needs whole placeholders such as {{body.id}}."));
	if (parseLimit(draft.coalesceSecs, COALESCE_SECS.min, COALESCE_SECS.max) === undefined)
		errors.push(
			t(
				"Coalesce window takes whole seconds from {{COALESCE_SECS_min}} to {{COALESCE_SECS_max}}.",
				{ COALESCE_SECS_min: COALESCE_SECS.min, COALESCE_SECS_max: COALESCE_SECS.max }
			)
		);
	else if (coalesce && draft.coalesceRestart && maxWait(draft) === undefined)
		errors.push(
			t(
				"Longest wait takes whole seconds from {{windowSecs_draft}} to {{MAX_WAIT_SECS_max}}, or blank for {{MAX_WAIT_SECS_default___3600}} hours.",
				{
					windowSecs_draft: windowSecs(draft),
					MAX_WAIT_SECS_max: MAX_WAIT_SECS.max,
					MAX_WAIT_SECS_default___3600: MAX_WAIT_SECS.default / 3600,
				}
			)
		);
	if (parseLimit(draft.dailyRuns, 1, Number.MAX_SAFE_INTEGER) === undefined)
		errors.push(t("Runs a day takes a whole number above 0, or blank for no cap."));
	const filters = parseFilters(draft.filters);
	if ("error" in filters) errors.push(filters.error);
	if (draft.kind === "hook" && draft.signed && draft.header.trim() === "")
		errors.push(t("Name the header the signature comes in."));
	return errors;
};

/** The coalesce window the draft gives, or the default one. */
const windowSecs = (draft: TaskDraft): number =>
	parseLimit(draft.coalesceSecs, COALESCE_SECS.min, COALESCE_SECS.max) ?? COALESCE_SECS.default;

/** The draft's longest wait: null for the default, undefined when the text isn't one. */
const maxWait = (draft: TaskDraft): number | null | undefined =>
	parseLimit(draft.coalesceMaxSecs, windowSecs(draft), MAX_WAIT_SECS.max);

/** The free text fields the draft allows that its prompt still uses. */
const allowedFields = (draft: TaskDraft): string[] | null => {
	const allowed = draft.fields;
	if (allowed === null) return null;
	return promptFields(draft.prompt, eventsOf(draft.kind))
		.filter((field) => field.free && allowed.includes(field.expression))
		.map((field) => field.expression);
};

const rulesFrom = (draft: TaskDraft): HookRules => {
	const filters = parseFilters(draft.filters);
	const text = (value: string) => value.trim() || null;
	const coalesce = text(draft.coalesceKey);
	const restart = coalesce !== null && draft.coalesceRestart;
	const fields = allowedFields(draft);
	return {
		filters: "filters" in filters ? filters.filters : [],
		replay_key: text(draft.replayKey),
		coalesce_key: coalesce,
		// A coalesce key needs a window, so it takes the default.
		coalesce_secs:
			parseLimit(draft.coalesceSecs, COALESCE_SECS.min, COALESCE_SECS.max) ??
			(coalesce ? COALESCE_SECS.default : null),
		coalesce_restart: restart,
		coalesce_max_secs: restart ? (maxWait(draft) ?? null) : null,
		max_age_minutes: parseLimit(draft.maxAge, 1, MAX_AGE_MINUTES) ?? null,
		daily_runs: parseLimit(draft.dailyRuns, 1, Number.MAX_SAFE_INTEGER) ?? null,
		// A task from before the list keeps having none.
		...(fields === null ? {} : { fields }),
		...(draft.kind === "github_events" && draft.repoPeople ? { authors: REPO_PEOPLE } : {}),
		...(draft.kind === "gitlab_events" && draft.repoPeople
			? { authors: GITLAB_PROJECT_PEOPLE }
			: {}),
	};
};

/** The moment the draft's day and time name, or null when they name none. */
export const onceMoment = (draft: TaskDraft): Timestamp | null =>
	momentOn(draft.onceDay, draft.onceTime, draft.zone)?.getTime() ?? null;

/** Whether two moments show the same day and minute. */
const sameMinute = (a: Timestamp, b: Timestamp) =>
	Math.floor(a / 60_000) === Math.floor(b / 60_000);

/**
 * Whether the draft is of a task that ran once and still names the time it
 * ran, so saving it leaves it done.
 */
export const staysDone = (draft: TaskDraft): boolean => {
	const saved = draft.saved?.trigger;
	const moment = onceMoment(draft);
	return (
		draft.kind === "once" &&
		saved?.type === "once" &&
		saved.done === true &&
		moment !== null &&
		sameMinute(moment, saved.at)
	);
};

const triggerFrom = (draft: TaskDraft, now: Timestamp): Trigger | string => {
	switch (draft.kind) {
		case "once": {
			const at = onceMoment(draft);
			if (at === null)
				return parseTime(draft.onceTime) && draft.onceDay
					? t("The clock skips that time that day. Pick another.")
					: t("Pick a date and a time.");
			const saved = draft.saved?.trigger;
			// One you leave as it was keeps its seconds, and that it's done.
			if (saved?.type === "once" && sameMinute(at, saved.at)) return saved;
			if (at <= now) return t("That time has passed. Pick a later one.");
			return { type: "once", at, zone: draft.zone };
		}
		case "every": {
			const minutes = parseLimit(draft.minutes, 1, Number.MAX_SAFE_INTEGER);
			return minutes ? { type: "every", minutes } : t("Run it every 1 minute or more.");
		}
		case "at": {
			const time = parseTime(draft.time);
			if (!time) return t("Pick a time of day.");
			const everyDay = draft.days.size === 0 || draft.days.size === WEEKDAYS.length;
			return {
				type: "at",
				time,
				days: everyDay ? [] : WEEKDAYS.map((w) => w.day).filter((d) => draft.days.has(d)),
				zone: draft.zone,
			};
		}
		case "hook": {
			const kept = draft.saved?.trigger.type === "hook" ? draft.saved.trigger : null;
			return {
				type: "hook",
				// A new hook starts off; `setHookOn` turns it on.
				on: kept?.on ?? false,
				signature: draft.signed
					? {
							header: draft.header.trim(),
							encoding: draft.encoding,
							prefix: draft.prefix,
							has_secret:
								kept?.signature?.has_secret === true || draft.secret.trim() !== "",
						}
					: null,
				rules: rulesFrom(draft),
				hold: draft.hold,
			};
		}
		case "github_events":
			if (!draft.repo) return t("Pick a repository.");
			if (draft.events.size === 0) return t("Pick at least one event.");
			return {
				type: "github_events",
				repo: draft.repo,
				events: [...draft.events].sort(),
				rules: rulesFrom(draft),
			};
		case "gitlab_events": {
			const project = gitlabProjectOf(draft.project);
			if (!project) return t("Pick a project.");
			const events = GITLAB_KINDS.filter((kind) => draft.events.has(kind));
			if (events.length === 0) return t("Pick at least one event.");
			return {
				type: "gitlab_events",
				host: project.host,
				project: project.path,
				events,
				rules: rulesFrom(draft),
			};
		}
	}
};

/** The check the draft gives, none, or why it can't be saved. */
const checkFrom = (draft: TaskDraft): TaskCheck | null | string => {
	if (!draft.checks || takesRequests(draft.kind)) return null;
	const command = draft.check.trim();
	if (!command) return t("Write the command that looks for work.");
	const minutes = parseLimit(draft.checkMinutes, 1, MAX_CHECK_MINUTES);
	if (!minutes)
		return t("The check may take 1 to {{minutes}} minutes.", { minutes: MAX_CHECK_MINUTES });
	return { command, minutes };
};

/** Where a draft's runs go, or why it can't be saved yet. */
export const targetFrom = (view: ViewState, draft: TaskDraft): TaskTarget | string => {
	if (draft.target === "agent") {
		const agent = draft.agent ? view.tables.agent.get(draft.agent) : undefined;
		const device = agent ? view.tables.workspace.get(agent.workspace)?.device : undefined;
		if (!agent || !device) return t("Pick the agent it sends the prompt to.");
		// Left out when off, as `maxd` writes it.
		return { type: "agent", device, agent: agent.id, ...(draft.fresh ? { fresh: true } : {}) };
	}
	const choices = taskChoices(view, draft.choices);
	const plan = planStart(view, choices);
	const { device } = resolve(view, choices);
	if (!plan.ok || !device) return plan.ok ? t("Pick where the agent runs.") : plan.reason;
	return { type: "new", device, spec: plan.spec };
};

/** The permission a new task is sent with, since `maxd` sets its own. */
export const NO_PERMISSION = "00000000-0000-0000-0000-000000000000";

/** The task a draft saves, or why it can't be saved. */
export type DraftResult =
	{ readonly ok: true; readonly task: Task } | { readonly ok: false; readonly reason: string };

/**
 * The task the draft describes. A new task takes `id`, a nil permission
 * that `maxd` replaces with one scoped to its target, and you as its
 * maker; an edit keeps what `maxd` set.
 */
export const taskFromDraft = (
	view: ViewState,
	draft: TaskDraft,
	id: TaskId,
	now: Timestamp = Date.now()
): DraftResult => {
	const name = draft.name.trim();
	if (!name) return { ok: false, reason: t("Give it a name.") };
	if (!draft.prompt.trim()) return { ok: false, reason: t("Write the prompt it sends.") };
	const errors = rulesErrors(draft);
	if (errors[0]) return { ok: false, reason: errors[0] };
	const trigger = triggerFrom(draft, now);
	if (typeof trigger === "string") return { ok: false, reason: trigger };
	const check = checkFrom(draft);
	if (typeof check === "string") return { ok: false, reason: check };
	const target = targetFrom(view, draft);
	if (typeof target === "string") return { ok: false, reason: target };
	const saved = draft.saved;
	return {
		ok: true,
		task: {
			id: saved?.id ?? id,
			name,
			prompt: draft.prompt,
			trigger,
			target,
			enabled: saved?.enabled ?? true,
			permission: saved?.permission ?? NO_PERMISSION,
			made_by: saved?.made_by ?? { type: "user" },
			next_run: saved?.next_run ?? null,
			last_run: saved?.last_run ?? null,
			...(check ? { check } : {}),
		},
	};
};
