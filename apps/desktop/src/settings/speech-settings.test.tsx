// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { NO_SPEECH } from "@/native/speech";
import { renderSpeech, SPEECH_ON } from "@/speech/testing";

import { SpeechSettings } from "./speech-settings";

describe("the Speech to text card", () => {
	it("says why an Intel Mac has none, and offers nothing there", async () => {
		await renderSpeech(<SpeechSettings />, { ...NO_SPEECH, intel_mac: true });
		expect(screen.getByText("Needs a Mac with Apple silicon")).toBeTruthy();
		expect(screen.queryByRole("switch")).toBeNull();
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("isn't there where the app can't dictate", async () => {
		await renderSpeech(<SpeechSettings />, NO_SPEECH);
		expect(screen.queryByText("Speech to text")).toBeNull();
	});

	it("shows the button's switch and the model where it can", async () => {
		await renderSpeech(<SpeechSettings />, SPEECH_ON);
		expect(screen.getByRole("switch", { name: "Microphone button" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Choose…" })).toBeTruthy();
	});
});
