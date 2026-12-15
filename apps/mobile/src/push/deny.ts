// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Deny from a notification's button, or a request's Allow once or For 1
// hour, answered in place through the same first-answer-wins path as the card. With the app in the background, the
// links come back up for the answer and go again after. One whose answer
// can't reach the device leaves a note to open MaxHQ instead. An action's
// buttons answer the same way, with what you typed in the notification:
// a value that fails its check, or an answer the device turns down,
// leaves a note saying why. Reject on a run that waits for your review
// rejects it with no comment, and one GitHub doesn't take leaves a note
// saying why.
//
// On an iPhone, the app's push listener calls `answerInPlace`. On Android
// the push module runs the task registered here instead (DenyTask.kt), in
// the app's JavaScript, with or without its screen. When the screen is up,
// the task answers through its services; when it isn't, through services of
// its own on the same core, let go once the answer is in.

import { t } from "@maxhq/shared/i18n";

import NetInfo from "@react-native-community/netinfo";
import * as Notifications from "expo-notifications";
import { AppRegistry, AppState } from "react-native";

import { answerActionButton, isActionButton } from "@maxhq/shared/push/action-buttons";
import { rejectFromButton, RUN_GATE_REJECT_ACTION } from "@maxhq/shared/run-gates/answer";
import {
	answerPushButton,
	DENY_ACTION,
	type PushTarget,
	pushTarget,
	targetPayload,
	UNREACHED_TITLE,
} from "@maxhq/shared/push/push";
import { phoneNetworkOf } from "@maxhq/shared/status/phone-network";
import { connectView, createViewStore } from "@maxhq/shared/view/store";

import { createSource } from "../data";
import type { PhoneCalls } from "../data/native-source";
import { OS } from "../platform";
import type { Services } from "../services";
import { PROMPT_CHANNEL } from "./channels";

/** The task's name, as DenyTask.kt starts it. */
export const DENY_TASK = "MaxhqDeny";

// The services of the app's screen while it's mounted.
let held: Services | null = null;

/** Lends the screen's services to a Deny from a notification until the returned call. */
export const holdServices = (services: Services): (() => void) => {
	held = services;
	return () => {
		if (held === services) held = null;
	};
};

/** Dials the links again while the app is in the background, as a new network does. */
const wakeLinks = async (phone: PhoneCalls) => {
	const kind = phoneNetworkOf(await NetInfo.fetch());
	if (kind) phone.networkChanged(kind);
};

/** Shows a note at once, on Android in the prompts' channel, that opens `target`. */
const note = (target: PushTarget, body?: string) =>
	Notifications.scheduleNotificationAsync({
		content: {
			title: t(UNREACHED_TITLE),
			...(body ? { body } : {}),
			data: targetPayload(target),
		},
		trigger: { channelId: PROMPT_CHANNEL },
	});

/**
 * Answers what `target` is about with the button `action`, through
 * `services`, with `text` typed in its field, for an action's button that
 * has one.
 */
export const answerInPlace = async (
	services: Services,
	target: PushTarget,
	action: string,
	text?: string | null
): Promise<void> => {
	const { source, phone } = services;
	if (phone && AppState.currentState !== "active") await wakeLinks(phone);
	if (action === RUN_GATE_REJECT_ACTION) {
		const outcome = await rejectFromButton(target, source);
		if (outcome.outcome === "unreached") await note(target);
		if (outcome.outcome === "refused") await note(target, outcome.reason);
		if (phone && AppState.currentState !== "active") phone.appState("background");
		return;
	}
	if (isActionButton(action)) {
		const outcome = await answerActionButton(action, text, target, source, Date.now());
		if (outcome.outcome === "unreached") await note(target);
		if (outcome.outcome === "refused") await note(target, outcome.reason);
		if (phone && AppState.currentState !== "active") phone.appState("background");
		return;
	}
	const inView = () => {
		// The core hears one view at a time, the newest, so a screen that
		// opens meanwhile has the view the task's own stopped hearing.
		const { view } = held ?? services;
		return target.attention
			? view.getState().view.tables.attention.get(target.attention)?.options
			: undefined;
	};
	const outcome = await answerPushButton(action, target, inView, (id, answer) =>
		source.answer(id, answer)
	);
	if (outcome === "unreached") await note(target);
	// Lets the links go again, as when the app leaves the screen.
	if (phone && AppState.currentState !== "active") phone.appState("background");
};

/**
 * Tells the core when the app next comes to the screen. The screen's own
 * services tell it only of a change they see, and a screen that mounts on
 * a core the task started comes up after the change.
 */
const wakeOnReturn = (phone: PhoneCalls) => {
	const watch = AppState.addEventListener("change", (state) => {
		if (state !== "active") return;
		watch.remove();
		phone.appState("active");
	});
};

const parsed = (data: unknown): unknown => {
	if (typeof data !== "string") return null;
	try {
		return JSON.parse(data);
	} catch {
		return null;
	}
};

/**
 * The task: `data` is the notification's data as JSON, as the push module
 * sends it, `action` the button, Deny unless it says otherwise, and `text`
 * what was typed in the button's field, for an action's.
 */
const denyFromTask = async ({
	data,
	action,
	text,
}: {
	data?: unknown;
	action?: unknown;
	text?: unknown;
}): Promise<void> => {
	const target = pushTarget(parsed(data));
	if (!target) return;
	const button = typeof action === "string" && action ? action : DENY_ACTION;
	const typed = typeof text === "string" ? text : null;
	if (held) return answerInPlace(held, target, button, typed);
	const { source, phone } = createSource();
	const view = createViewStore();
	const stop = connectView(view, source);
	try {
		await answerInPlace({ source, phone, view }, target, button, typed);
	} finally {
		stop();
	}
	if (phone && AppState.currentState !== "active") wakeOnReturn(phone);
};

/** Registers the task on Android, where the push module starts it. Call it before the app mounts. */
export const registerDenyTask = (): void => {
	if (OS !== "android") return;
	AppRegistry.registerHeadlessTask(
		DENY_TASK,
		() => (data) =>
			denyFromTask(data).catch((error: unknown) => console.warn("Couldn't deny", error))
	);
};
