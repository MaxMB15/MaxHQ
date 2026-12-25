// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Speech to text for one window: how it stands in the app, the recording
// that's on, and whether the dialog that sets it up is open. The boxes, the
// key, the dialog and Settings all read it here.

import type { SpeechState, StopReason } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";
import { createDictation, type Dictation } from "@maxhq/shared/speech/dictation";
import { noticesOf, showFailure } from "@maxhq/shared/ui/inbox-notice";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices } from "@/app/services";
import { NO_SPEECH, onSpeechChanged, speechHost, speechState } from "@/native/speech";

/** What the window knows about speech to text besides the recording. */
type SpeechWindow = {
	readonly state: SpeechState;
	/** Whether the dialog that picks a model is open. */
	readonly choosing: boolean;
	/** Whether the system refused the microphone, until the next press. */
	readonly refused: boolean;
};

export type Speech = {
	readonly window: StoreApi<SpeechWindow>;
	readonly dictation: Dictation;
};

const all = new WeakMap<Services, Speech>();

/** Speech to text for one window. */
export const speechOf = (services: Services): Speech => {
	const known = all.get(services);
	if (known) return known;
	const window = createStore<SpeechWindow>(() => ({
		state: NO_SPEECH,
		choosing: false,
		refused: false,
	}));
	const dictation = createDictation({
		host: speechHost,
		settings: () => {
			const { words, send } = window.getState().state.prefs;
			return { words, send };
		},
		needsModel: () => window.setState({ choosing: true }),
		noAccess: () => window.setState({ refused: true }),
	});
	const speech = { window, dictation };
	all.set(services, speech);
	return speech;
};

/** What to say about a recording that ended by itself. Silence ends one often, and you set how long it takes. */
const whyStopped = (why: StopReason): string | null => {
	switch (why) {
		case "quiet":
			return null;
		case "out_of_sight":
			return t(
				"MaxHQ stopped listening, since you couldn't see that the microphone was on. What you said by then is in the box."
			);
		case "too_long":
			return t("MaxHQ stopped listening after 10 minutes. What you said is in the box.");
	}
};

/**
 * Follows speech to text in the app, and says what went wrong with a
 * recording. Returns a call that stops.
 */
export const watchSpeech = (services: Services): (() => void) => {
	const { window, dictation } = speechOf(services);
	let stop: (() => void) | null = null;
	let gone = false;
	const take = (state: SpeechState) => window.setState({ state });
	const failed = (error: unknown) => console.warn("Couldn't read speech to text", error);
	onSpeechChanged(take).then((unlisten) => {
		if (gone) unlisten();
		else stop = unlisten;
	}, failed);
	speechState().then((state) => {
		if (!gone) take(state);
	}, failed);
	const quiet = dictation.view.subscribe(({ trouble, stopped }, before) => {
		if (trouble !== null && trouble !== before.trouble)
			showFailure(noticesOf(services), trouble);
		const why = stopped !== null && stopped !== before.stopped ? whyStopped(stopped) : null;
		if (why !== null) showFailure(noticesOf(services), why);
	});
	return () => {
		gone = true;
		stop?.();
		quiet();
	};
};

/** Whether boxes offer to dictate: the app can, and you didn't turn it off. */
export const useCanDictate = (): boolean =>
	useStore(speechOf(useServices()).window, ({ state }) => state.supported && state.prefs.on);
