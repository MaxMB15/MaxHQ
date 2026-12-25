// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A window for the speech tests, with speech to text on and a microphone
// that says what a test tells it to.

import type { SpeechState } from "@maxhq/shared/bindings";
import type { Heard, SpeechHost } from "@maxhq/shared/speech/dictation";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";
import { act, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { NO_SPEECH } from "@/native/speech";

import { speechOf } from "./store";

type Started = Awaited<ReturnType<SpeechHost["start"]>>;

/** Stands in for `speechHost`, with what the last recording listens to. */
export const fakeHost = () => {
	let tell: (heard: Heard) => void = () => undefined;
	return {
		start: vi.fn((_words: readonly string[], listener: (heard: Heard) => void) => {
			tell = listener;
			return Promise.resolve<Started>("listening");
		}),
		finish: vi.fn(() => Promise.resolve()),
		cancel: vi.fn(() => Promise.resolve()),
		/** Tells the recording something, as the app would. */
		tell: (heard: Heard) => act(() => tell(heard)),
	};
};

/** Speech to text on, with nothing picked yet. */
export const SPEECH_ON: SpeechState = {
	...NO_SPEECH,
	supported: true,
	prefs: { ...NO_SPEECH.prefs, on: true },
};

/** Whether the tests' buttons can be seen. jsdom lays nothing out, so it can't tell. */
export const sight = { clear: true };
document.elementFromPoint = () =>
	sight.clear ? document.querySelector('[aria-pressed="true"]') : document.body;

/** Draws `children` in a window whose speech to text stands as `state`. */
export const renderSpeech = async (children: ReactNode, state: SpeechState = SPEECH_ON) => {
	let services: Services | null = null;
	const Take = () => {
		services = useServices();
		return null;
	};
	const view = render(
		<ServicesProvider
			source={mockSource({ now: () => NOW, tick: false, scenario: "connected" })}
			ui={createUiStore()}
		>
			<Take />
			{children}
		</ServicesProvider>
	);
	const speech = speechOf(services!);
	// The window first hears that a browser has none.
	await settle();
	act(() => speech.window.setState({ state }));
	return { ...view, services: services!, speech };
};

/** Lets the promises a press started settle. */
export const settle = () =>
	act(async () => {
		// Not a timer, which a test may have made fake.
		for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
	});
