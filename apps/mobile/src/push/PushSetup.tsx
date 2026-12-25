// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Push on the phone: gives the token to the core, tells the core which
// agent and dispatcher conversation are on screen, and opens or answers
// what a push is about. A push about a run that waits for your review
// opens the inbox at its card.
// Deny, a reach request's Allow once, and an action's buttons with what
// you typed in their field, answer in place, once the phone is unlocked
// (deny.ts, categories.ts). iOS wakes
// the app in the background for it, or starts it there when it wasn't
// running. Android 12 and later run the push module's task for it, which
// starts the app's code without its screen when it isn't running; before
// 12, where Android can't ask for the unlock without opening the app, it
// opens the app, which answers here. Notifications for the agent you
// open, and for prompts answered since, leave the notification list. An
// Android phone's pushes come through FCM and the push module, which hands
// the app the same payload an iPhone's extension does.

import { useI18n } from "@maxhq/shared/i18n";

import { createNavigationContainerRef } from "@react-navigation/native";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { createStore } from "zustand";

import type { AgentId } from "@maxhq/shared/bindings";
import {
	handledNotifications,
	heardLive,
	type Presented,
	pushEnvironment,
	type PushTarget,
	pushTarget,
	pushToken,
	setDenyOpensApp,
} from "@maxhq/shared/push/push";
import { SYNC_GRACE_MS } from "@maxhq/shared/status/reach";
import { linkForDevice } from "@maxhq/shared/view/select";

import type { Screens } from "../navigation";
import { focusGate } from "../features/attention/run-gate-focus";
import { type Services, useServices } from "../services";
import { platform } from "../platform";
import { withBackgroundTime } from "../platform/background";
import { answersInPlace, pushCategories } from "./categories";
import { makeChannels } from "./channels";
import { pushOpens } from "./open-target";
import { answerInPlace, holdServices } from "./deny";
import { pushStore } from "./kinds";
import { checkPermission, pushTopic } from "./permission";

/** The app's navigation, so a push can open its agent from outside a screen. */
export const pushNavigation = createNavigationContainerRef<Screens>();

/**
 * The dispatcher conversation whose sheet is open on the screen in front,
 * which the dispatcher sets, so the core counts it as watched.
 */
export const shownDispatcher = createStore<{ readonly agent: AgentId | null }>(() => ({
	agent: null,
}));

const READY_TRIES = 50;
const READY_EVERY_MS = 100;

/**
 * Opens the agent once the navigation is up, as after a cold start, Usage
 * for a push about an account, the inbox at a run gate's card for a push
 * about a run that waits for your review, the list of the agents a
 * device's restart cut off for that push, a device's CLIs for a push about
 * an update of one, its page for a push about a disk that runs short, or
 * the PR for a push about new commits on it.
 */
const openAgent = (services: Services, target: PushTarget, tries = READY_TRIES) => {
	if (pushNavigation.isReady()) {
		const opens = pushOpens(target);
		switch (opens.screen) {
			case "Inbox":
				focusGate(opens.gate);
				pushNavigation.navigate("Inbox");
				break;
			case "Usage":
				pushNavigation.navigate("Usage");
				break;
			case "Restart":
				pushNavigation.navigate("Restart", { device: opens.device });
				break;
			case "Clis":
				pushNavigation.navigate("SettingsPage", { page: "clis", device: opens.device });
				break;
			case "Device": {
				const link = linkForDevice(services.view.getState().view, opens.device);
				if (link) pushNavigation.navigate("Device", { link: link.id });
				else pushNavigation.navigate("Devices");
				break;
			}
			case "MergeWait":
				pushNavigation.navigate("MergeWait", { wait: opens.wait });
				break;
			case "Agent": {
				const { agent, attention } = opens;
				pushNavigation.navigate("Agent", attention ? { agent, attention } : { agent });
				break;
			}
		}
	} else if (tries > 0) {
		setTimeout(() => openAgent(services, target, tries - 1), READY_EVERY_MS);
	}
};

/**
 * What a notification carries: an iPhone push's user info, or the data of
 * a local note or of what the push module shows on Android.
 */
const payloadOf = (notification: Notifications.Notification): unknown => {
	const { trigger, content } = notification.request;
	const push =
		trigger && "type" in trigger && trigger.type === "push" ? trigger.payload : undefined;
	return push ?? content.data;
};

/**
 * Whether Deny, and a reach request's Allow once, open the app: where it
 * can't answer from the background, and on Android before 12, which can't
 * ask for the unlock without opening the app. An Android press that does
 * open the app answers in `respond`.
 */
const denyOpensApp =
	!platform.answersInBackground || (Platform.OS === "android" && Platform.Version < 31);
// The prompts' switch and channel say what Deny does on this phone.
setDenyOpensApp(denyOpensApp);

// A response can come both from the listener and as the last response
// after a reload, so each is handled once.
const responded = new Set<string>();
// The newest responses are enough to tell, so a long session keeps no more.
const RESPONDED_KEPT = 50;

const respond = async (services: Services, response: Notifications.NotificationResponse) => {
	const once = `${response.notification.request.identifier} ${response.actionIdentifier}`;
	if (responded.has(once)) return;
	responded.add(once);
	if (responded.size > RESPONDED_KEPT)
		responded.delete(responded.values().next().value as string);
	const target = pushTarget(payloadOf(response.notification));
	if (!target) return;
	if (answersInPlace(response.actionIdentifier)) {
		const { actionIdentifier: action, userText } = response;
		await withBackgroundTime(() => answerInPlace(services, target, action, userText));
	} else {
		openAgent(services, target);
	}
};

/** The agent on screen, if any. */
export const shownAgent = (): AgentId | null => {
	const route = pushNavigation.isReady() ? pushNavigation.getCurrentRoute() : undefined;
	return route?.name === "Agent" ? (route.params as Screens["Agent"]).agent : null;
};

/**
 * Whether you're looking at the agent's prompt: on its own screen, in the
 * dispatcher's sheet, or in the list, which has a card for each agent it
 * `lists` that waits on you.
 */
export const showsPrompt = (agent: AgentId, lists: (agent: AgentId) => boolean): boolean => {
	const talking = shownDispatcher.getState().agent;
	if (shownAgent() === agent || talking === agent) return true;
	const route = pushNavigation.isReady() ? pushNavigation.getCurrentRoute() : undefined;
	// The open sheet covers the list.
	return route?.name === "Inbox" && talking === null && lists(agent);
};

const presentedNow = async (): Promise<Presented[]> =>
	(await Notifications.getPresentedNotificationsAsync()).map((notification) => ({
		id: notification.request.identifier,
		target: pushTarget(payloadOf(notification)),
	}));

/**
 * Clears the notifications that are done with while the app is on screen:
 * the ones for the agent you're looking at, prompts answered since, and
 * what the bell cleared on any screen. It looks as you move between
 * screens and come back to the app, and a while after the view changes,
 * once the devices have had time to sync.
 */
const clearHandled = (services: Services): (() => void) => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const clear = async () => {
		if (AppState.currentState !== "active") return;
		const presented = await presentedNow();
		const view = services.view.getState().view;
		const done = handledNotifications(presented, view, shownAgent(), Date.now());
		await Promise.all(done.map((id) => Notifications.dismissNotificationAsync(id)));
	};
	const run = () => {
		clear().catch((error: unknown) => console.warn("Couldn't clear notifications", error));
	};
	const later = () => {
		timer ??= setTimeout(() => {
			timer = undefined;
			run();
		}, SYNC_GRACE_MS);
	};
	const moved = pushNavigation.addListener("state", run);
	const changed = services.view.subscribe(later);
	const back = AppState.addEventListener("change", (state) => {
		if (state === "active") run();
	});
	return () => {
		clearTimeout(timer);
		moved();
		changed();
		back.remove();
	};
};

const setUp = async (services: Services): Promise<() => void> => {
	const { phone } = services;
	const stops: (() => void)[] = [];
	const topic = pushTopic();
	if (!phone || !topic) return () => {};

	// A prompt the view has buzzes and shows the app's own banner instead.
	Notifications.setNotificationHandler({
		handleNotification: async (notification) => {
			const live = heardLive(
				pushTarget(payloadOf(notification)),
				services.view.getState().view
			);
			return {
				shouldShowBanner: !live,
				shouldShowList: true,
				shouldPlaySound: !live,
				shouldSetBadge: false,
			};
		},
	});
	await makeChannels();
	// Deny and Allow once answer once the phone is unlocked, without opening
	// the app where it can. Android 12 and later ask for the unlock through
	// the push module, which marks each button so; `isAuthenticationRequired`
	// is iOS's.
	await Promise.all(
		pushCategories(denyOpensApp).map(({ id, actions }) =>
			Notifications.setNotificationCategoryAsync(id, actions)
		)
	);
	stops.push(clearHandled(services));

	const tapped = Notifications.addNotificationResponseReceivedListener((response) => {
		void respond(services, response);
	});
	stops.push(() => tapped.remove());
	const first = Notifications.getLastNotificationResponse();
	if (first) {
		Notifications.clearLastNotificationResponse();
		void respond(services, first);
	}

	const environment = pushEnvironment(Constants.expoConfig?.extra?.appVariant);
	const send = () => {
		const { token, kinds } = pushStore.getState();
		if (token)
			phone.pushToken(pushToken(token, topic, environment, kinds, platform.pushService));
	};
	stops.push(pushStore.subscribe(send));
	const renewed = Notifications.addPushTokenListener(({ data }) => {
		if (typeof data === "string") pushStore.setState({ token: data });
	});
	stops.push(() => renewed.remove());

	// The Paired step asks; here it reads again on each return, as from Settings.
	checkPermission();
	const back = AppState.addEventListener("change", (state) => {
		if (state === "active") checkPermission();
	});
	stops.push(() => back.remove());
	return () => {
		for (const stop of stops) stop();
	};
};

/**
 * Tells the core which agent is on screen, so its device holds back that
 * agent's pushes, and which dispatcher conversation shows. While the app
 * is active, both count as watched.
 */
const watchScreen = (services: Services): (() => void) => {
	const { phone } = services;
	if (!phone) return () => {};
	let shown = JSON.stringify([null, null]);
	const report = () => {
		const agent = shownAgent();
		const dispatcher = shownDispatcher.getState().agent;
		const now = JSON.stringify([agent, dispatcher]);
		if (now === shown) return;
		shown = now;
		phone.presence(agent, dispatcher);
	};
	const moved = pushNavigation.addListener("state", report);
	const talked = shownDispatcher.subscribe(report);
	return () => {
		moved();
		talked();
	};
};

/** Mounted once inside the services, beside the navigation it opens. */
export const PushSetup = () => {
	const { language } = useI18n();
	const services = useServices();
	useEffect(() => {
		let stop = () => {};
		let gone = false;
		setUp(services).then(
			(stopped) => (gone ? stopped() : (stop = stopped)),
			(error: unknown) => console.warn("Couldn't set up pushes", error)
		);
		const unwatch = watchScreen(services);
		const release = holdServices(services);
		return () => {
			gone = true;
			stop();
			unwatch();
			release();
		};
	}, [services, language]);
	return null;
};
