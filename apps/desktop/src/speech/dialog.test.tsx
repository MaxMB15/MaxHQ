// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { FoundSpeechModel, SpeechOffer, SpeechState } from "@maxhq/shared/bindings";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SpeechSettings } from "@/settings/speech-settings";

import { NoMicrophoneDialog, SpeechModelDialog } from "./dialog";
import { renderSpeech, SPEECH_ON } from "./testing";

const native = vi.hoisted(() => ({
	speechChoices: vi.fn(),
	takeFoundModel: vi.fn(),
	downloadModel: vi.fn(),
	pickModel: vi.fn(),
	pauseDownload: vi.fn(() => Promise.resolve()),
	openMicrophoneSettings: vi.fn(() => Promise.resolve()),
	microphones: vi.fn(() => Promise.resolve(["MacBook Pro Microphone", "Headset"])),
	setSpeechPrefs: vi.fn(() => Promise.resolve()),
	removeModel: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/native/speech", async (original) => ({
	...(await original<typeof import("@/native/speech")>()),
	...native,
}));

const FOUND: FoundSpeechModel = {
	name: "Parakeet Unified EN 0.6B",
	model: "parakeet-unified-en-0.6b",
	quant: "Q8_0",
	languages: ["en"],
	path: "/cache/parakeet.gguf",
	bytes: 731_357_568,
	place: "Hugging Face cache",
};
const OFFER: SpeechOffer = {
	id: "nemotron-labs-unified-asr-0.6b",
	name: "Nemotron Labs Unified ASR 0.6B",
	maker: "NVIDIA",
	license: "OpenMDW 1.1",
	license_url: "https://example.com/license",
	languages: ["en", "nl", "de", "fr", "es", "it"],
	bytes: 740_361_088,
};
const USING: SpeechState = {
	...SPEECH_ON,
	prefs: { ...SPEECH_ON.prefs, model: FOUND.path },
	model: { found: FOUND, path: FOUND.path, downloaded: false },
};

beforeEach(() => {
	vi.clearAllMocks();
	native.speechChoices.mockResolvedValue({ found: [FOUND], offers: [OFFER] });
});

describe("the dialog that picks a model", () => {
	const open = async () => {
		const view = await renderSpeech(<SpeechModelDialog />);
		act(() => view.speech.window.setState({ choosing: true }));
		return { ...view, dialog: screen.getByRole("dialog") };
	};

	it("offers the model you have first, uses it and closes", async () => {
		const { dialog, speech } = await open();
		const radios = await within(dialog).findAllByRole<HTMLInputElement>("radio");
		expect(radios.map(({ checked }) => checked)).toEqual([true, false, false]);
		expect(dialog.textContent).toContain("English only. Hugging Face cache, 731 MB.");
		native.takeFoundModel.mockImplementation(() => {
			speech.window.setState({ state: USING });
			return Promise.resolve();
		});
		fireEvent.click(within(dialog).getByRole("button", { name: "Use this model" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(native.takeFoundModel).toHaveBeenCalledWith(FOUND.path);
	});

	it("downloads another, shows how far it is, and can pause", async () => {
		const { dialog, speech } = await open();
		fireEvent.click(await within(dialog).findByRole("radio", { name: /Nemotron/ }));
		native.downloadModel.mockReturnValue(new Promise(() => undefined));
		fireEvent.click(within(dialog).getByRole("button", { name: "Download" }));
		expect(native.downloadModel).toHaveBeenCalledWith(OFFER.id);
		const download = { model: OFFER.id, done: 185e6, total: 740e6, failed: null };
		act(() => speech.window.setState({ state: { ...SPEECH_ON, download } }));
		const bar = within(dialog).getByRole("progressbar");
		expect(bar.getAttribute("aria-valuenow")).toBe("25");
		fireEvent.click(within(dialog).getByRole("button", { name: "Pause" }));
		expect(native.pauseDownload).toHaveBeenCalledOnce();
	});

	it("stays open and says why when a file isn't a speech model", async () => {
		native.pickModel.mockRejectedValue(new Error("This isn't a GGUF file."));
		const { dialog } = await open();
		fireEvent.click(await within(dialog).findByRole("radio", { name: /Another model file/ }));
		fireEvent.click(within(dialog).getByRole("button", { name: "Choose a file…" }));
		const alert = await within(dialog).findByRole("alert");
		expect(alert.textContent).toBe("This isn't a GGUF file.");
	});

	it("looks for models only while it's open", async () => {
		const { speech } = await renderSpeech(<SpeechModelDialog />);
		expect(native.speechChoices).not.toHaveBeenCalled();
		act(() => speech.window.setState({ choosing: true }));
		await screen.findAllByRole("radio");
		expect(native.speechChoices).toHaveBeenCalledOnce();
	});
});

describe("a microphone the system keeps off", () => {
	it("opens the system's settings for it", async () => {
		const { speech } = await renderSpeech(<NoMicrophoneDialog />);
		act(() => speech.window.setState({ refused: true }));
		fireEvent.click(screen.getByRole("button", { name: "Open System Settings" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(native.openMicrophoneSettings).toHaveBeenCalledOnce();
	});
});

describe("the Speech to text card", () => {
	it("never offers to remove a file MaxHQ didn't download", async () => {
		const { speech } = await renderSpeech(<SpeechSettings />, USING);
		expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
		const downloaded = { ...USING, model: { ...USING.model!, downloaded: true } };
		act(() => speech.window.setState({ state: downloaded }));
		fireEvent.click(screen.getByRole("button", { name: "Remove" }));
		expect(native.removeModel).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Delete" }));
		expect(native.removeModel).toHaveBeenCalledOnce();
	});

	it("saves your words, each once, when you leave the field", async () => {
		await renderSpeech(<SpeechSettings />, USING);
		const words = screen.getByRole("textbox", { name: "Words to get right" });
		fireEvent.change(words, { target: { value: "Quietmark, , devflow, Quietmark" } });
		expect(native.setSpeechPrefs).not.toHaveBeenCalled();
		fireEvent.blur(words);
		expect(native.setSpeechPrefs).toHaveBeenCalledWith({
			...USING.prefs,
			words: ["Quietmark", "devflow"],
		});
	});

	it("isn't there on a computer without an engine", async () => {
		const { container } = await renderSpeech(<SpeechSettings />, {
			...USING,
			supported: false,
		});
		expect(container.textContent).toBe("");
	});
});
