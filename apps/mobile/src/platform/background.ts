// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Time in the background for something on its way, such as an answer from a
// notification's buttons or a message you send as you lock the phone. On an
// iPhone it comes from the app's own module in modules/maxhq-background, and
// lasts about half a minute. Android stops the app's timers as it leaves the
// screen, unless a task of the app runs, so there the push module runs one,
// HoldTask.kt, which ends with the last thing that holds it. Neither needs a
// permission. A build from before the modules has neither, and gets what the
// system gives.

import { requireOptionalNativeModule } from "expo";
import { AppRegistry } from "react-native";

import { androidNative } from "./android-native";
import { type Cut, links } from "./links";
import { OS } from "./index";

/** The task's name, as HoldTask.kt starts it. */
const HOLD_TASK = "MaxhqHold";

type Background = { hold(): Promise<void>; release(): Promise<void> };

const onAndroid = (): Background => {
	let holds = 0;
	let end = () => {};
	let running = Promise.resolve();
	AppRegistry.registerHeadlessTask(HOLD_TASK, () => () => running);
	return {
		hold: async () => {
			holds += 1;
			if (holds > 1) return;
			running = new Promise((resolve) => (end = resolve));
			androidNative?.hold?.();
		},
		release: async () => {
			holds -= 1;
			if (holds === 0) end();
		},
	};
};

const native =
	OS === "android" ? onAndroid() : requireOptionalNativeModule<Background>("MaxhqBackground");

const quietly = async (call: (() => Promise<void>) | undefined) => {
	try {
		await call?.();
	} catch (error: unknown) {
		console.warn("Couldn't change the background time", error);
	}
};

/** Runs `work` with the app kept running in the background until it ends. */
export const withBackgroundTime = async <T>(work: () => Promise<T>): Promise<T> => {
	await quietly(native ? () => native.hold() : undefined);
	try {
		return await work();
	} finally {
		void quietly(native ? () => native.release() : undefined);
	}
};

/**
 * Runs `work` with the links to your devices kept as well, also once the
 * app leaves the screen, when `left` runs. `work` hears when its time is up.
 */
export const whileLinked = async <T>(
	work: (cut: Cut) => Promise<T>,
	left?: () => void
): Promise<T> => {
	const { cut, done } = links.hold(left);
	try {
		return await withBackgroundTime(() => work(cut));
	} finally {
		done();
	}
};
