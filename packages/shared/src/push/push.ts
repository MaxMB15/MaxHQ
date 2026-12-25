// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the phone does with pushes, apart from the calls that reach iOS:
// which kinds you want, what a push points at, and how a lock screen
// button turns into an answer. A push comes as maxd writes it, with the
// agent as its thread, the request under "e", and what the extension
// opened under "m". An iPhone's pushes go through APNs and an Android
// phone's through FCM, which only a maxd from FCM_SINCE on knows.

import { formatList, t } from "../i18n";

import {
	type ActionNeed,
	type AgentId,
	type AttentionAnswer,
	type AttentionId,
	type AttentionOption,
	type DeviceId,
	FCM_SINCE,
	type PushEnvironment,
	type PushKind,
	type PushService,
	type PushToken,
	RUN_GATES_SINCE,
	type RunGateId,
	type Timestamp,
	type ValueAsk,
	type ValueKind,
} from "../bindings";
import { FOR_HOUR_ID } from "../agent-access/time-limit";
import { approvalChoices } from "../agent-view/answer";
import type { ActionResult } from "../data/source";
import { agentSynced, linkSynced } from "../status/reach";
import { inboxOf, isCleared } from "../view/inbox";
import { all, type ViewState } from "../view/replica";
import { deviceName, linkForDevice } from "../view/select";

/** A switch for one kind of push, with what it's for. */
export type PushKindInfo = {
	readonly kind: PushKind;
	readonly label: string;
	readonly detail: string;
	/** What else a phone gets with it, which a computer only lists in the bell. */
	readonly phones?: string;
};

let denyOpens = false;

/**
 * Tells the prompts' switch that Deny on a notification opens MaxHQ to
 * answer, as it does on Android before 12. Elsewhere it answers without
 * opening the app.
 */
export const setDenyOpensApp = (opens: boolean): void => {
	denyOpens = opens;
};

/**
 * The switches, in the order settings shows them. Each reads in the words
 * for the interface's system, as `setInterfaceOs` set it, and the prompts'
 * switch says whether Deny opens MaxHQ, as `setDenyOpensApp` set it.
 */
export const PUSH_KINDS: readonly PushKindInfo[] = [
	{
		kind: "needs_input",
		get label() {
			return t("Needs input");
		},
		get detail() {
			return denyOpens
				? t(
						"A permission, a question or a secret. Open it to answer. Deny also works from the notification and opens MaxHQ once the phone is unlocked."
					)
				: t(
						"A permission, a question or a secret. Open it to answer. Deny also works from the lock screen."
					);
		},
	},
	{
		kind: "run_gate",
		get label() {
			return t("Approvals");
		},
		get detail() {
			return t(
				"A run waits for your review on GitHub, such as a release at its signing step. Open it to approve or reject it. Reject also works from the notification."
			);
		},
	},
	{
		kind: "error",
		get label() {
			return t("Error");
		},
		get detail() {
			return t("An agent stopped on an error");
		},
	},
	{
		kind: "finished",
		get label() {
			return t("Finished");
		},
		get detail() {
			return t("Only when it has nothing left to wait for");
		},
	},
	{
		kind: "update",
		get label() {
			return t("Updates");
		},
		get detail() {
			return t("An agent asks you to look while it keeps working");
		},
		get phones() {
			return t("An agent CLI's update brought new models, or failed.");
		},
	},
	{
		kind: "limit",
		get label() {
			return t("Limit");
		},
		get detail() {
			return t(
				"An agent waits for a usage limit to reset, or a process uses too much memory or CPU"
			);
		},
	},
];

/** Every kind is on until you turn one off, as on the Mac. */
export const DEFAULT_KINDS: readonly PushKind[] = PUSH_KINDS.map((each) => each.kind);

/** The kinds with one switched, in settings order. */
export const switchKind = (kinds: readonly PushKind[], kind: PushKind, on: boolean): PushKind[] =>
	DEFAULT_KINDS.filter((each) => (each === kind ? on : kinds.includes(each)));

/** The kinds there were before Updates, which a plain list kept then knew of. */
const KINDS_BEFORE_UPDATES: readonly PushKind[] = ["needs_input", "error", "finished", "limit"];

/**
 * The kinds kept as JSON, or every kind when there are none or they don't
 * read. What's kept names the kinds it knew of, so one that came since
 * starts on. A plain list, as kept before Updates, knew the four before it.
 */
export const readKinds = (text: string | null): PushKind[] => {
	if (text === null) return [...DEFAULT_KINDS];
	try {
		const kept: unknown = JSON.parse(text);
		const saved = Array.isArray(kept)
			? { kinds: kept, known: KINDS_BEFORE_UPDATES }
			: record(kept);
		const { kinds, known } = saved;
		if (!Array.isArray(kinds) || !Array.isArray(known)) return [...DEFAULT_KINDS];
		return DEFAULT_KINDS.filter((kind) => kinds.includes(kind) || !known.includes(kind));
	} catch {
		return [...DEFAULT_KINDS];
	}
};

/** The kinds as JSON for `readKinds`, with every kind there is now as known. */
export const writeKinds = (kinds: readonly PushKind[]): string =>
	JSON.stringify({ kinds, known: DEFAULT_KINDS });

/** The APNs host a build's tokens belong to: a development build's go to the sandbox. */
export const pushEnvironment = (variant: unknown): PushEnvironment =>
	variant === "development" ? "sandbox" : "production";

/**
 * What the phone gives the devices. It goes again when the token or the
 * kinds change, and the core gives it to each device as its link comes up.
 * `service` is the one the token belongs to: FCM for an Android phone,
 * where `topic` is the app's package name and `environment` goes unused.
 */
export const pushToken = (
	token: string,
	topic: string,
	environment: PushEnvironment,
	kinds: readonly PushKind[],
	service: PushService = "apns"
): PushToken => ({ token, topic, environment, kinds: [...kinds], service });

/**
 * Whether `device`'s maxd takes a phone's token for `service`. One from
 * before FCM_SINCE would refuse an Android phone's, so the core doesn't
 * give it one. A device whose protocol isn't known yet counts as taking
 * it, since the core gives it the token then.
 */
export const takesPushes = (view: ViewState, device: DeviceId, service: PushService): boolean => {
	if (service !== "fcm") return true;
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol === null || protocol >= FCM_SINCE;
};

/** The devices this phone's pushes through `service` wait on an update of, by name. */
export const awaitingPushUpdate = (view: ViewState, service: PushService): string[] =>
	[
		...new Set(
			all(view, "device_link").flatMap((link) =>
				link.claim || link.device === null ? [] : [link.device]
			)
		),
	]
		.filter((device) => !takesPushes(view, device, service))
		.map((device) => deviceName(view, device))
		.sort((a, b) => a.localeCompare(b));

/**
 * What the phone says about the devices whose maxd is too old for its
 * pushes through `service`, or null when every device takes them.
 */
export const pushUpdateNote = (view: ViewState, service: PushService): string | null => {
	const names = awaitingPushUpdate(view, service);
	return names.length === 0
		? null
		: t("Update maxd on {{devices}} to get their pushes on this phone.", {
				devices: formatList(names),
				count: names.length,
			});
};

/**
 * What an action's push says of it, sealed to the phone, so its buttons
 * can check a typed value before it goes: whether the agent waits for it,
 * its fallback, and the value it asks for.
 */
export type PushAction = {
	readonly need: ActionNeed;
	readonly fallback: string | null;
	readonly value: ValueAsk | null;
};

/** What a push points at. */
export type PushTarget = {
	readonly agent: AgentId;
	/** The request it's about, for one that waits on you. */
	readonly attention: AttentionId | null;
	/** The request's choices, when the extension opened them. */
	readonly options: readonly AttentionOption[];
	/** What an action's push says of it, when the extension opened it. */
	readonly action?: PushAction;
};

const text = (value: unknown): string | null =>
	typeof value === "string" && value !== "" ? value : null;

const record = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const optionList = (value: unknown): AttentionOption[] =>
	Array.isArray(value)
		? value.flatMap((each) => {
				const { id, label, kind } = record(each);
				return typeof id === "string" && typeof label === "string"
					? [{ id, label, ...(typeof kind === "string" ? { kind } : {}) }]
					: [];
			})
		: [];

const VALUE_KINDS: readonly ValueKind[] = ["text", "ip", "url", "path", "number", "secret"];

/** The value an action's push asks for, or null when there's none or it doesn't read. */
const valueAsk = (value: unknown): ValueAsk | null => {
	const { label, kind, placeholder } = record(value);
	if (typeof label !== "string" || !VALUE_KINDS.includes(kind as ValueKind)) return null;
	return { label, kind: kind as ValueKind, placeholder: text(placeholder) };
};

/**
 * What an action's push says of it, or none when it isn't one or doesn't
 * read. A value of a kind this app doesn't know counts as none, so a
 * button that sends one leaves the check to the device.
 */
const pushAction = (value: unknown): PushAction | undefined => {
	const { need, fallback, value: asked } = record(value);
	if (need !== "required" && need !== "optional") return undefined;
	return { need, fallback: text(fallback), value: valueAsk(asked) };
};

/**
 * What a push's payload points at, or null for one that isn't MaxHQ's.
 * What the extension opened comes first, then what maxd sent in the clear:
 * the agent is an iPhone push's thread and under "t" on Android.
 */
export const pushTarget = (payload: unknown): PushTarget | null => {
	const push = record(payload);
	const opened = record(push.m);
	const agent = text(opened.agent) ?? text(record(push.aps)["thread-id"]) ?? text(push.t);
	if (!agent) return null;
	const action = pushAction(opened.action);
	return {
		agent,
		attention: text(opened.attention) ?? text(push.e),
		options: optionList(opened.options),
		...(action ? { action } : {}),
	};
};

/** How maxd names what a push about an account points at, as one before a banked reset expires. */
const ACCOUNT_PUSH = "account:";

/** Whether a push is about an account rather than an agent, so a tap opens Usage. */
export const aboutAccount = (target: PushTarget): boolean => target.agent.startsWith(ACCOUNT_PUSH);

/** How maxd names what a push about a run that waits for your review points at. */
const RUN_GATE_PUSH = "run-gate:";

/** The run gate a push is about, so a tap opens its card, or null for one about something else. */
export const runGateOf = (target: PushTarget): RunGateId | null =>
	target.agent.startsWith(RUN_GATE_PUSH) ? target.agent.slice(RUN_GATE_PUSH.length) : null;

/** The payload of the note that stands in for a button whose answer didn't go. */
export const targetPayload = (target: PushTarget): Record<string, unknown> => ({
	m: {
		agent: target.agent,
		attention: target.attention,
		...(target.action ? { action: target.action } : {}),
	},
});

/** The category a permission push sits in, as maxd names it. */
export const PERMISSION_CATEGORY = "permission";

/**
 * The one button on a permission push. A notification shows only part of a
 * request, so saying yes takes opening its card.
 */
export const DENY_ACTION = "deny";

/** The no among a request's choices, or null when none fits. */
export const denyAnswer = (options: readonly AttentionOption[]): AttentionAnswer | null => {
	const { deny } = approvalChoices(options);
	return deny ? { type: "option", id: deny.id } : null;
};

/**
 * The category a reach request's push sits in on the phone, with Allow
 * once beside Deny. maxd sends it as a permission push; its two choices,
 * by these IDs, are what mark it.
 */
export const REACH_CATEGORY = "agent-reach";

/**
 * The yes on a reach request's push. It lets the one call go; lasting
 * access never comes from a notification.
 */
export const ALLOW_ONCE_ACTION = "allow_once";

/** Whether a push's choices are a reach request's: Allow once and Deny, by ID, and nothing else. */
export const isReachPush = (options: readonly AttentionOption[]): boolean =>
	options.length === 2 &&
	options.some((option) => option.id === ALLOW_ONCE_ACTION) &&
	options.some((option) => option.id === DENY_ACTION);

/**
 * The category an access request's push sits in on the phone: a test
 * device, starting an agent, or reaching an agent you named, with Allow
 * once, For 1 hour and Deny. maxd sends it as a permission push; its three
 * choices, by these IDs, are what mark it. Always never comes from a
 * notification.
 */
export const ACCESS_CATEGORY = "agent-access";

/** The For 1 hour button on an access request's push: a time limit of an hour. */
export const FOR_HOUR_ACTION = FOR_HOUR_ID;

/** Whether a push's choices are an access request's: Allow once, For 1 hour and Deny, by ID, and nothing else. */
export const isAccessPush = (options: readonly AttentionOption[]): boolean =>
	options.length === 3 &&
	[ALLOW_ONCE_ACTION, FOR_HOUR_ACTION, DENY_ACTION].every((id) =>
		options.some((option) => option.id === id)
	);

/** The answer a push's button gives among the request's choices, or null when none fits. */
export const buttonAnswer = (
	action: string,
	options: readonly AttentionOption[]
): AttentionAnswer | null => {
	if (action === DENY_ACTION) return denyAnswer(options);
	if (action === ALLOW_ONCE_ACTION && (isReachPush(options) || isAccessPush(options)))
		return { type: "option", id: ALLOW_ONCE_ACTION };
	if (action === FOR_HOUR_ACTION && isAccessPush(options))
		return { type: "option", id: FOR_HOUR_ACTION };
	return null;
};

/** How long a button's answer keeps trying while the links come up. */
export const ANSWER_PATIENCE_MS = 20_000;

const RETRY_MS = 1_000;

/** Whether a failure may clear once the device's link is up and its view in. */
const mayClear = (result: ActionResult): boolean =>
	result.status === "error" &&
	(result.error.kind === "not_connected" || result.error.kind === "not_found");

/** How a button's answer went. */
export type ButtonOutcome =
	/** It went, or another answer was first, which the card shows. */
	| "sent"
	/** It never reached the device, so the phone says to open MaxHQ. */
	| "unreached";

/**
 * Sends a button's answer, trying again while the device isn't connected
 * or its view isn't in yet, as after the app opens from the lock screen.
 * The first answer wins on the device, so another one coming first is no
 * failure here.
 */
export const answerFromButton = async (
	send: () => Promise<ActionResult>,
	patience: number = ANSWER_PATIENCE_MS,
	wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
): Promise<ButtonOutcome> => {
	let waited = 0;
	for (;;) {
		let result: ActionResult;
		try {
			result = await send();
		} catch {
			return "unreached";
		}
		if (!mayClear(result)) return result.status === "error" ? "unreached" : "sent";
		if (waited >= patience) return "unreached";
		await wait(RETRY_MS);
		waited += RETRY_MS;
	}
};

/** What a button finds while the request's choices aren't in yet, so it tries again. */
const NOT_YET: ActionResult = {
	status: "error",
	error: {
		kind: "not_found",
		get what() {
			return t("This request");
		},
	},
};

/**
 * Answers a push's request from its button: Deny, a reach or access
 * request's Allow once, or an access request's For 1 hour. The choices
 * come with the push when the extension opened it,
 * or else from the view once it's in, so the answer waits for the view as
 * it waits for the link. A request the view holds with no choices is one
 * only its card may answer, so the phone says to open MaxHQ straight away.
 */
export const answerPushButton = (
	action: string,
	target: PushTarget,
	optionsInView: () => readonly AttentionOption[] | undefined,
	answer: (attention: AttentionId, answer: AttentionAnswer) => Promise<ActionResult>,
	patience?: number,
	wait?: (ms: number) => Promise<void>
): Promise<ButtonOutcome> => {
	const { attention } = target;
	if (!attention) return Promise.resolve("unreached");
	return answerFromButton(
		async () => {
			const options = target.options.length > 0 ? target.options : optionsInView();
			if (!options) return NOT_YET;
			const picked = buttonAnswer(action, options);
			return picked
				? answer(attention, picked)
				: { status: "error", error: { kind: "failed", message: t("No choice fits.") } };
		},
		patience,
		wait
	);
};

/** Denies a push's request from its button, as `answerPushButton` does. */
export const denyFromButton = (
	target: PushTarget,
	optionsInView: () => readonly AttentionOption[] | undefined,
	answer: (attention: AttentionId, answer: AttentionAnswer) => Promise<ActionResult>,
	patience?: number,
	wait?: (ms: number) => Promise<void>
): Promise<ButtonOutcome> =>
	answerPushButton(DENY_ACTION, target, optionsInView, answer, patience, wait);

/** The note that says a button's answer didn't go. */
export const UNREACHED_TITLE = "Open MaxHQ to answer";

/** A notification still in Notification Center, and what it points at. */
export type Presented = { readonly id: string; readonly target: PushTarget | null };

/** How maxd names a finished turn's push, which a phone shows under that ID. */
const FINISHED_PUSH = "done:";

/** How maxd names an update's push. */
const UPDATE_PUSH = "update:";

/**
 * Whether what a push says is over: a prompt answered, or cleared from the
 * bell since it was asked, a finished turn seen or cleared from the bell,
 * or an update seen. Other pushes stay.
 */
const pushOver = (view: ViewState, id: string, target: PushTarget): boolean => {
	const agent = view.tables.agent.get(target.agent);
	if (target.attention !== null) {
		const asked = view.tables.attention.get(target.attention);
		return !asked || (agent !== undefined && isCleared(inboxOf(agent), asked.created_at));
	}
	if (id.startsWith(UPDATE_PUSH)) return !agent?.update;
	return id.startsWith(FINISHED_PUSH) && agent?.activity.state !== "done_unread";
};

/**
 * Whether a run that waited for your review has moved on: its gate is gone
 * from the view, and a device that watches has synced since, so the gate's
 * absence is news rather than a link that hasn't caught up. With no device
 * saying it watches, any whose maxd can watch counts.
 */
const gateOver = (view: ViewState, gate: RunGateId, now: Timestamp): boolean => {
	if (view.tables.run_gate.has(gate)) return false;
	const watching = all(view, "run_gate_watch")
		.filter((watch) => watch.state === "watching")
		.map((watch) => watch.device);
	const devices =
		watching.length > 0
			? watching
			: all(view, "device_link").flatMap((link) =>
					link.device !== null && (link.protocol ?? 0) >= RUN_GATES_SINCE
						? [link.device]
						: []
				);
	return devices.some((device) => {
		const link = linkForDevice(view, device);
		return link !== undefined && linkSynced(link, now);
	});
};

/**
 * The notifications that are done with: every one for the agent on
 * screen, and each whose prompt or finished turn is over, as the bell
 * clears them on any screen, and each about a run that waited for your
 * review once it moved on. It counts as over only once the device that
 * would say otherwise has synced, so a phone that can't reach it, or
 * hasn't heard from it yet, keeps it.
 */
export const handledNotifications = (
	presented: readonly Presented[],
	view: ViewState,
	shown: AgentId | null,
	now: Timestamp
): string[] =>
	presented.flatMap(({ id, target }) => {
		if (!target) return [];
		const gate = runGateOf(target);
		if (gate !== null) return gateOver(view, gate, now) ? [id] : [];
		if (target.agent === shown) return [id];
		return pushOver(view, id, target) && agentSynced(view, target.agent, now) ? [id] : [];
	});

/**
 * Whether a push that comes while the app is in front is about a prompt
 * the live view holds. That one gets the app's own haptic and banner, so
 * the system's banner and sound stay away.
 */
export const heardLive = (target: PushTarget | null, view: ViewState): boolean =>
	target?.attention != null && view.tables.attention.has(target.attention);
