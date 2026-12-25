// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What each setting reads from the text a released app saved, and the text
// it saves. The keys and texts are spelled out here, as v1.0.0 wrote them,
// so a change that would lose someone's setting fails.

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Services } from "@/app/services";

// Each window reads its settings once, so each test loads them afresh.
beforeEach(() => {
	vi.resetModules();
});

const read = <T>(use: () => T): T => renderHook(use).result.current;
const window1 = () => ({}) as Services;
const saved = (key: string) => localStorage.getItem(key);

const chord = (code: string, alt = false) => ({
	code,
	control: true,
	alt,
	shift: true,
	meta: false,
});

describe("settings from a released app", () => {
	it.each([
		["maxhq.port-prompts", async () => (await import("@/ports/prompts-prefs")).portPrompts],
		[
			"maxhq.turn-edits",
			async () => (await import("@/agent-view/turn-edits-pref")).turnEditsPref,
		],
	])("reads and saves %s", async (key, load) => {
		localStorage.setItem(key, "off");
		const pref = await load();
		const services = window1();
		expect(read(() => pref.use(services))).toBe(false);
		pref.set(services, true);
		expect(saved(key)).toBe("on");
		pref.set(services, false);
		expect(saved(key)).toBe("off");
		localStorage.clear();
		expect(read(() => pref.use(window1()))).toBe(true);
	});

	it("reads and saves how long hidden conversations stay", async () => {
		localStorage.setItem("maxhq.hidden-linger", "30");
		const { setLinger, useLingerMinutes } = await import("@/settings/linger-prefs");
		expect(read(useLingerMinutes)).toBe(30);
		setLinger(0);
		expect(saved("maxhq.hidden-linger")).toBe("0");
	});

	it("reads and saves the second step of an approval", async () => {
		localStorage.setItem("maxhq.approval-prefs", '{"confirm":false}');
		const { setApprovalPrefs, useApprovalPrefs } = await import("@/app/approval-prefs");
		expect(read(useApprovalPrefs)).toEqual({ confirm: false });
		setApprovalPrefs({ confirm: true });
		expect(saved("maxhq.approval-prefs")).toBe('{"confirm":true}');
	});

	it("reads and saves the prompts' colors and times", async () => {
		const text =
			'{"question":"violet","action":"#112233","pulseMinutes":3,"laterMinutes":[5,30],"morningHour":7}';
		localStorage.setItem("maxhq.prompts", text);
		const { promptPrefs, setPromptPrefs } = await import("@/app/prompt-prefs");
		expect(promptPrefs()).toEqual({
			question: "violet",
			action: "#112233",
			pulseMinutes: 3,
			laterMinutes: [5, 30],
			morningHour: 7,
		});
		setPromptPrefs({ ...promptPrefs(), morningHour: 8 });
		expect(saved("maxhq.prompts")).toBe(text.replace('Hour":7', 'Hour":8'));
	});

	it("reads and saves the Dock badge", async () => {
		// Version 1 knew no updates, which count for it.
		localStorage.setItem("maxhq.dock-badge", '{"version":1,"show":true,"counts":["waiting"]}');
		const { setBadgePrefs, useBadgePrefs } = await import("@/native/dock-badge");
		expect(read(() => useBadgePrefs((prefs) => prefs))).toEqual({
			show: true,
			counts: ["waiting", "update"],
		});
		setBadgePrefs({ show: false });
		expect(saved("maxhq.dock-badge")).toBe(
			'{"version":2,"show":false,"counts":["waiting","update"]}'
		);
	});

	it("reads and saves the raw text keys and what the usual ones do", async () => {
		const keys = { copy: chord("KeyB"), cut: chord("KeyX"), paste: chord("KeyP", true) };
		localStorage.setItem("maxhq.raw-text-keys", JSON.stringify({ version: 1, ...keys }));
		localStorage.setItem(
			"maxhq.usual-clipboard",
			'{"version":1,"copy":"raw","paste":"formatted"}'
		);
		const prefs = await import("@/raw-clipboard/prefs");
		expect(prefs.rawKeys()).toEqual(keys);
		expect(prefs.usualForms()).toEqual({ copy: "raw", paste: "formatted" });
		prefs.setRawKey("paste", chord("KeyV"));
		expect(saved("maxhq.raw-text-keys")).toBe(
			JSON.stringify({ version: 1, ...keys, paste: chord("KeyV") })
		);
		prefs.setUsualForms({ paste: "raw" });
		expect(saved("maxhq.usual-clipboard")).toBe('{"version":1,"copy":"raw","paste":"raw"}');
		prefs.resetClipboardPrefs();
		expect(saved("maxhq.raw-text-keys")).toBeNull();
		expect(saved("maxhq.usual-clipboard")).toBeNull();
		expect(prefs.usualForms()).toEqual({ copy: "formatted", paste: "formatted" });
	});

	it("reads and saves the sidebar", async () => {
		const text =
			'{"version":1,"workingShelf":true,"snoozePresets":[{"kind":"after","minutes":30}],"open":false,"width":300}';
		localStorage.setItem("maxhq.sidebar", text);
		const { prefsOf, setPrefs } = await import("@/sidebar/prefs");
		const services = window1();
		expect(prefsOf(services).getState()).toEqual({
			workingShelf: true,
			snoozePresets: [{ kind: "after", minutes: 30 }],
			// Newer than that app, which skips it in what's saved.
			otherPlacesRead: false,
			open: false,
			width: 300,
		});
		setPrefs(services, { open: true });
		expect(saved("maxhq.sidebar")).toBe(
			text.replace('"open":false', '"otherPlacesRead":false,"open":true')
		);
	});

	it("reads and saves the open shelves", async () => {
		localStorage.setItem("maxhq.shelves", '{"version":1,"open":["snoozed"]}');
		const { loadShelves, watchShelves } = await import("@/sidebar/open-shelves");
		const { createUiStore } = await import("@maxhq/shared/ui/store");
		expect(loadShelves()).toEqual(new Set(["snoozed"]));
		const ui = createUiStore();
		const stop = watchShelves({ ui } as Services);
		ui.getState().toggleShelf("settled");
		expect(saved("maxhq.shelves")).toBe('{"version":1,"open":["settled"]}');
		stop();
	});
});
