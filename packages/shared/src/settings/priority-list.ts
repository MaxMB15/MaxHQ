// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Priority lists: which account, model and effort level agents run on,
// first choice first. A device keeps one with the rules every list there
// goes by, and a project or an agent can have its own. `maxd` moves the
// agents. Here are the lists as a page shows and changes them, the same on
// the desktop and the phone. What an agent's list has it do is in
// `agent-view/route`.

import { effortLabel, takesEffort } from "../agent-view/effort";
import {
	type Account,
	type Agent,
	type DeviceId,
	type ProjectId,
	ROUTING_DEFAULTS,
	ROUTING_MAX_STEPS,
	ROUTING_SINCE,
	type RouteStep,
	type RoutingSettings,
} from "../bindings";
import { failureOf } from "../data/failure";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { cloudServerOf, isLocalAccount } from "../status/agent-kind";
import { formatPercent, formatWhen, plural } from "../status/format";
import { accountName, blockingWindow } from "../status/usage";
import type { ViewState } from "../view/replica";
import { accounts, linkForDevice, modelsOf } from "../view/select";

/** A device's list and rules, with every one said. */
export type FilledRouting = Required<RoutingSettings>;

/** Whether a device's `maxd` moves agents along a list, by the last version its link had. */
export const routesAgents = (view: ViewState, device: DeviceId | null | undefined): boolean =>
	device != null && (linkForDevice(view, device)?.protocol ?? 0) >= ROUTING_SINCE;

/** Whether a device's agents go by lists: its `maxd` can, and you turned them on. */
export const listsOn = (view: ViewState, device: DeviceId | null | undefined): boolean =>
	routesAgents(view, device) && view.tables.device_settings.get(device!)?.routing?.on === true;

/** A device's list and rules, with the defaults for what it doesn't say. */
export const filledRouting = (kept: RoutingSettings | undefined): FilledRouting => ({
	...ROUTING_DEFAULTS,
	steps: [],
	...kept,
});

/** Whether two lists have the same steps. */
export const sameSteps = (a: readonly RouteStep[], b: readonly RouteStep[]): boolean =>
	a.length === b.length &&
	a.every((step, at) => {
		const other = b[at]!;
		return (
			step.account === other.account &&
			(step.model ?? null) === (other.model ?? null) &&
			(step.effort ?? null) === (other.effort ?? null) &&
			(step.spare ?? false) === (other.spare ?? false) &&
			(step.by_use ?? false) === (other.by_use ?? false)
		);
	});

/** Whether two devices' lists and rules say the same. */
export const sameRouting = (
	one: RoutingSettings | undefined,
	other: RoutingSettings | undefined
): boolean => {
	const a = filledRouting(one);
	const b = filledRouting(other);
	return (
		a.on === b.on &&
		sameSteps(a.steps, b.steps) &&
		a.keep_percent === b.keep_percent &&
		a.stay_minutes === b.stay_minutes &&
		a.room_percent === b.room_percent &&
		a.moves_a_day === b.moves_a_day &&
		a.notify === b.notify
	);
};

const VENDOR_ORDER = ["claude", "codex", "cursor", "acp"];

/** The accounts a list on `device` can name: subscriptions first, then what runs locally or is paid by use. */
export const listAccounts = (view: ViewState, device: DeviceId): Account[] =>
	accounts(view)
		.filter((account) => account.device === device)
		.sort(
			(a, b) =>
				Number(isLocalAccount(a)) - Number(isLocalAccount(b)) ||
				VENDOR_ORDER.indexOf(a.vendor) - VENDOR_ORDER.indexOf(b.vendor) ||
				a.id.localeCompare(b.id)
		);

/** Whether an account looks signed in, so a list made for you can name it. */
const usable = (account: Account): boolean =>
	account.usage !== null || account.email !== null || account.models.length > 0;

/** Whether an account costs money by use, as a cloud service does. */
const costsByUse = (view: ViewState, account: Account): boolean =>
	cloudServerOf(account, view.tables.model_server) !== undefined;

/** Whether an account costs nothing past what you pay already: a plan, or a model on hardware you run. */
const costsNothingMore = (view: ViewState, account: Account): boolean =>
	!isLocalAccount(account) ||
	(view.tables.model_server.has(account.model_server ?? "") && !costsByUse(view, account));

/**
 * A sensible list from the accounts the device has: one for each vendor,
 * then one that runs locally, each on its default model. What costs money
 * by use is never in it: that's yours to add.
 */
export const suggestedSteps = (view: ViewState, device: DeviceId): RouteStep[] => {
	const seen = new Set<string>();
	return listAccounts(view, device).flatMap((account) => {
		const kind = isLocalAccount(account) ? "local" : account.vendor;
		// An agent you added yourself isn't a plan, and a list never guesses about one.
		if (account.vendor === "acp" || seen.has(kind) || !usable(account)) return [];
		if (!costsNothingMore(view, account)) return [];
		seen.add(kind);
		return [{ account: account.id }];
	});
};

/** A plan to use up before the others, as one click sets it up. */
export type UseUpFirst = {
	readonly account: string;
	/** Such as "Use up Codex Pro first". */
	readonly label: string;
	readonly steps: RouteStep[];
};

// How much is used of the longest limit an account has, to offer first what
// has the most left.
const usedOf = (account: Account): number => {
	const longest = (account.usage?.windows ?? [])
		.filter((window) => window.scope === null)
		.sort((a, b) => b.window_minutes - a.window_minutes)[0];
	return longest?.used_percent ?? 100;
};

/**
 * The plans to use up before the others, the one with the most left first.
 * Each makes a list of all your plans with that one at the top. None with
 * fewer than two plans, since there's nothing to choose then.
 */
export const firstPlans = (view: ViewState, device: DeviceId): UseUpFirst[] => {
	const steps = suggestedSteps(view, device);
	const plans = steps.flatMap(({ account }) => {
		const found = view.tables.account.get(account);
		return found && !isLocalAccount(found) ? [found] : [];
	});
	if (steps.length < 2) return [];
	return plans
		.sort((a, b) => usedOf(a) - usedOf(b))
		.map((account) => ({
			account: account.id,
			label: t("Use up {{name}} first", { name: listName(view, account) }),
			steps: [
				...steps.filter((step) => step.account === account.id),
				...steps.filter((step) => step.account !== account.id),
			],
		}));
};

/** What an account is called in a list, with who it is when another there has the same name. */
export const listName = (view: ViewState, account: Account): string => {
	const name = accountName(account, view.tables.model_server);
	const twin = accounts(view).some(
		(other) =>
			other.id !== account.id &&
			other.device === account.device &&
			accountName(other, view.tables.model_server) === name
	);
	return twin ? `${name} (${account.email ?? account.label})` : name;
};

/** One step as a page shows it. */
export type StepRow = {
	/** Stands for the step while its place changes. */
	readonly key: string;
	readonly name: string;
	/** What needs saying about it now, such as that it's used up, or null. */
	readonly note: string | null;
	readonly model: string;
	readonly models: readonly Option[];
	readonly effort: string;
	/** Its levels, or none when its account takes none. */
	readonly efforts: readonly Option[];
	/** When agents go there: whenever it has room, or for what would go unused. */
	readonly when: StepWhen;
	/** The two, or none for an account without a limit that could go unused. */
	readonly whens: readonly Option[];
};

/** When agents go to a step. */
export type StepWhen = "room" | "spare";

const whenOptions = (): Option[] => [
	{ value: "room", label: t("Whenever it has room") },
	{
		value: "spare",
		label: t("Only what would go unused"),
		detail: t("While less of its week is used than has gone by"),
	},
];

const modelOf = (step: RouteStep): string => step.model ?? "";

const noteOf = (
	view: ViewState,
	step: RouteStep,
	account: Account | undefined,
	now: number
): string | null => {
	if (!account) return t("This account isn't on the device any more, so it's skipped.");
	if (costsByUse(view, account))
		return step.by_use === true
			? t("Costs money by use")
			: t(
					"It costs money by use, so no agent goes here. Remove it and add it again to allow that."
				);
	const blocked = blockingWindow(account);
	if (!blocked || (blocked.resetsAt !== null && blocked.resetsAt <= now)) return null;
	return blocked.resetsAt === null
		? t("Used up now")
		: t("Used up until {{when}}", { when: formatWhen(blocked.resetsAt, now) });
};

/** A list's steps as a page shows them. */
export const stepRows = (view: ViewState, steps: readonly RouteStep[], now: number): StepRow[] =>
	steps.map((step) => {
		const account = view.tables.account.get(step.account);
		const models = modelsOf(view, account);
		const taken = steps
			.filter((other) => other !== step && other.account === step.account)
			.map(modelOf);
		const standard = models.find((choice) => choice.default);
		const listed: Option[] = [
			{
				value: "",
				label: t("Default model"),
				...(standard ? { detail: standard.label } : {}),
			},
			...models.map(({ id, label }) => ({ value: id, label })),
		];
		const model = modelOf(step);
		if (!listed.some((option) => option.value === model))
			listed.push({ value: model, label: model });
		const runs = models.find((choice) => choice.id === model) ?? standard;
		const levels = account && takesEffort(account.vendor) ? (runs?.efforts ?? []) : [];
		const effort = step.effort ?? "";
		const all = effort === "" || levels.includes(effort) ? levels : [...levels, effort];
		return {
			key: `${step.account}:${model}`,
			name: account ? listName(view, account) : t("An account that's gone"),
			note: noteOf(view, step, account, now),
			model,
			models: listed.filter((option) => !taken.includes(option.value)),
			effort,
			efforts:
				levels.length === 0
					? []
					: [
							{ value: "", label: t("Default effort") },
							...all.map((level) => ({ value: level, label: effortLabel(level) })),
						],
			when: step.spare === true ? "spare" : "room",
			whens: account && isLocalAccount(account) ? [] : whenOptions(),
		};
	});

/** The accounts a list can still take a step of, as a picker's options. */
export const addOptions = (
	view: ViewState,
	device: DeviceId,
	steps: readonly RouteStep[]
): Option[] =>
	steps.length >= ROUTING_MAX_STEPS
		? []
		: listAccounts(view, device)
				.filter((account) => freeModel(view, account, steps) !== null)
				.map((account) => ({
					value: account.id,
					label: listName(view, account),
					detail: costsByUse(view, account)
						? t("Costs money by use")
						: isLocalAccount(account)
							? t("Local model")
							: (account.email ?? account.label),
				}));

/** The first of an account's models a list doesn't have yet, "" for its default, or null for none. */
const freeModel = (
	view: ViewState,
	account: Account,
	steps: readonly RouteStep[]
): string | null => {
	const taken = steps.filter((step) => step.account === account.id).map(modelOf);
	const models = modelsOf(view, account)
		.filter((choice) => !choice.default || !taken.includes(""))
		.map((choice) => choice.id);
	return ["", ...models].find((model) => !taken.includes(model)) ?? null;
};

/** The list with a step of `account` at its end, as you add one. One that costs money by use says you agreed. */
export const withAccount = (
	view: ViewState,
	steps: readonly RouteStep[],
	account: Account
): RouteStep[] => {
	const model = freeModel(view, account, steps);
	return model === null
		? [...steps]
		: [
				...steps,
				{
					account: account.id,
					...(model === "" ? {} : { model }),
					...(costsByUse(view, account) ? { by_use: true } : {}),
				},
			];
};

/** The list with the step at `at` moved up or down by one. */
export const withMoved = (steps: readonly RouteStep[], at: number, by: -1 | 1): RouteStep[] => {
	const next = [...steps];
	const [step] = next.splice(at, 1);
	if (step) next.splice(Math.max(0, at + by), 0, step);
	return next;
};

/** The list without the step at `at`. */
export const without = (steps: readonly RouteStep[], at: number): RouteStep[] =>
	steps.filter((_, place) => place !== at);

/** The list with another model or effort level for the step at `at`; "" is the default. */
export const withChoice = (
	steps: readonly RouteStep[],
	at: number,
	choice: { readonly model: string } | { readonly effort: string } | { readonly spare: boolean }
): RouteStep[] =>
	steps.map((step, place) => {
		if (place !== at) return step;
		const next = { ...step, ...choice };
		// Another model can take other levels, so it starts at its default.
		if ("model" in choice) delete next.effort;
		if (next.model === "") delete next.model;
		if (next.effort === "") delete next.effort;
		if (next.spare !== true) delete next.spare;
		return next;
	});

/** What the settings of a list say. */
export const PRIORITY_WORDS = {
	get title() {
		return t("Priority list");
	},
	get hint() {
		return t("Off by default");
	},
	get on() {
		return t("Use a priority list");
	},
	get onHint() {
		return t(
			"For using up one subscription before another, such as Codex first, then Claude. Turning it off leaves every agent on what it runs."
		);
	},
	get intro() {
		return t(
			"New agents start on the first step that has room. When a usage limit is reached, an agent goes on with the next step, and goes back once it has room again. An agent that never ran on a higher step stays where it is, unless you ask it to go."
		);
	},
	get same() {
		return t(
			"Another model of the same account keeps the session. Another account gets a summary of the conversation, so it reads part of it again. Sub-agents always run where their lead does."
		);
	},
	get nothing() {
		return t("Sign in to an account on this device first.");
	},
	get add() {
		return t("Add a step");
	},
	get up() {
		return t("Move up");
	},
	get down() {
		return t("Move down");
	},
	get drop() {
		return t("Remove");
	},
	get model() {
		return t("Model");
	},
	get effort() {
		return t("Effort");
	},
	get when() {
		return t("When");
	},
	get keep() {
		return t("Leave some of the week unused");
	},
	get keepHint() {
		return t(
			"An agent goes on with the next step once only this much of a limit of a day or longer is left. With nothing else to go to, it uses the rest."
		);
	},
	get stay() {
		return t("Stay at least");
	},
	get stayHint() {
		return t("How long an agent stays on a step before it goes back to a higher one.");
	},
	get room() {
		return t("Room to go back");
	},
	get roomHint() {
		return t(
			"How much of its limits a higher step needs free before an agent goes back to it. A long conversation needs a little more, since going back reads it again."
		);
	},
	get moves() {
		return t("Moves a day");
	},
	get movesHint() {
		return t(
			"The most moves an agent makes in a day that it doesn't have to. One at its limit always moves."
		);
	},
	get notify() {
		return t("Tell me when an agent moves");
	},
	get notifyHint() {
		return t("The agent posts it as an update. Its conversation always says so.");
	},
};

const percents = (values: readonly number[], value: number, zero: string): Option[] =>
	[...new Set([...values, value])]
		.sort((a, b) => a - b)
		.map((percent) => ({
			value: String(percent),
			label: percent === 0 ? zero : formatPercent(percent),
		}));

/** The choices for the share of a week to leave. */
export const keepOptions = (value: number): Option[] =>
	percents([0, 5, 10, 20, 30], value, t("Use it all"));

/** The choices for the room a higher step needs. */
export const roomOptions = (value: number): Option[] =>
	percents([5, 10, 20, 30, 50], value, t("Any"));

/** The choices for how long an agent stays. */
export const stayOptions = (value: number): Option[] =>
	[...new Set([0, 15, 30, 60, 120, 300, value])]
		.sort((a, b) => a - b)
		.map((minutes) => ({
			value: String(minutes),
			label:
				minutes === 0
					? t("Any time")
					: minutes % 60 === 0
						? plural(minutes / 60, "hour")
						: plural(minutes, "minute"),
		}));

/** The choices for how often an agent moves. */
export const movesOptions = (value: number): Option[] =>
	[...new Set([0, 2, 4, 6, 12, 24, value])]
		.sort((a, b) => a - b)
		.map((count) => ({
			value: String(count),
			label: count === 0 ? t("Only at a limit") : String(count),
		}));

/** Which list a project or an agent goes by, as a picker shows it. */
export type ListKind = "device" | "own" | "none";

// What a pick of a plan to use up first starts with, before its account.
const FIRST = "first:";

const firstOptions = (view: ViewState, device: DeviceId): Option[] =>
	firstPlans(view, device).map(({ account, label }) => ({ value: FIRST + account, label }));

/** The steps a pick in such a picker keeps, where an own list starts from `from`. */
export const pickedSteps = (
	view: ViewState,
	device: DeviceId,
	pick: string,
	from: readonly RouteStep[]
): RouteStep[] | null => {
	if (pick === "device") return null;
	if (pick === "none") return [];
	const first = firstPlans(view, device).find(({ account }) => FIRST + account === pick);
	return first?.steps ?? [...from];
};

/** A project's own list on a device, or null when it goes by the device's. */
export const projectSteps = (
	view: ViewState,
	project: ProjectId,
	device: DeviceId
): readonly RouteStep[] | null => {
	for (const settings of view.tables.project_settings.values())
		if (settings.project === project && settings.device === device)
			return settings.routing ?? null;
	return null;
};

/** Which of the three a kept list is. */
export const listKind = (steps: readonly RouteStep[] | null): ListKind =>
	steps === null ? "device" : steps.length === 0 ? "none" : "own";

/** The choices between the device's list, one of its own, and none. */
export const listKinds = (view: ViewState, device: DeviceId, name: string): Option[] => [
	{ value: "device", label: t("{{name}}'s list", { name }) },
	...firstOptions(view, device),
	{ value: "own", label: t("Its own list") },
	{ value: "none", label: t("No list") },
];

/** What a list of a project's or an agent's own starts from: the one it had until then. */
export const ownFrom = (
	view: ViewState,
	project: ProjectId | null,
	device: DeviceId
): readonly RouteStep[] => {
	const inherited = listFor(view, project, device);
	return inherited.length > 0 ? inherited : suggestedSteps(view, device);
};

/** Saves a project's list on a device. Gives why it didn't, if it didn't. */
export const saveProjectSteps = async (
	source: Pick<DataSource, "setProjectRouting">,
	project: ProjectId,
	device: DeviceId,
	steps: RouteStep[] | null
): Promise<string | null> => {
	try {
		return failureOf(await source.setProjectRouting(device, project, steps));
	} catch (error) {
		console.warn("Couldn't save a project's priority list", error);
		return t("Couldn't save it. Try again.");
	}
};

/** The list a new agent goes by: its project's on the device, else the device's. */
export const listFor = (
	view: ViewState,
	project: ProjectId | null,
	device: DeviceId | null | undefined
): readonly RouteStep[] => {
	if (device == null || !listsOn(view, device)) return [];
	const own = project === null ? null : projectSteps(view, project, device);
	return own ?? filledRouting(view.tables.device_settings.get(device)?.routing).steps;
};

/** An agent's own list as its editor shows it. */
export type AgentList = {
	/** Its own steps, empty for no list, or null while it goes by another's. */
	readonly steps: readonly RouteStep[] | null;
	/** The steps an own list starts from. */
	readonly from: readonly RouteStep[];
	readonly kinds: readonly Option[];
};

/** What an agent's editor starts from, or null when its device keeps no list for it. */
export const agentList = (view: ViewState, agent: Agent): AgentList | null => {
	const device = view.tables.workspace.get(agent.workspace)?.device;
	if (device === undefined || agent.parent !== null || agent.control !== "held") return null;
	if (!listsOn(view, device)) return null;
	const project = view.tables.workspace.get(agent.workspace)?.project ?? null;
	return {
		steps: agent.inbox?.routing ?? null,
		from: ownFrom(view, project, device),
		kinds: [
			{ value: "device", label: t("Its project's or device's list") },
			...firstOptions(view, device),
			{ value: "own", label: t("Its own list") },
			{ value: "none", label: t("No list") },
		],
	};
};
