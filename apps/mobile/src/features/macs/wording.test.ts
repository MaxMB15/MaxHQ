// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import { setInterfaceOs } from "@maxhq/shared/i18n";
import { device, entities, link } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";

import type { PairedMac } from "../../data/native-source";
import { forgetWords, pairNote } from "./macs";
import {
	computerOs,
	computerWording,
	onTheComputer,
	setComputerWording,
	tc,
	tcOwn,
	unknownWording,
} from "./wording";

/** A paired computer named `name` whose own device runs `os`, with a box it reaches. */
const computer = (name: string, keeper = name): PairedMac => ({
	keeper,
	name,
	by_hand: false,
	devices: [
		{ device: `dev-${name}`, link: `link-${name}`, name, elsewhere: false },
		{
			device: `dev-box-${name}`,
			link: `link-box-${name}`,
			name: `box-${name}`,
			elsewhere: true,
		},
	],
});

const MAC = computer("studio");
const PC = computer("tower");
const LINUX = computer("desk");
const UNSEEN = computer("away");
const BY_HAND: PairedMac = { ...computer("pi"), by_hand: true };

const view = applySnapshot({
	seq: 1,
	entities: entities({
		links: ["studio", "tower", "desk", "pi"].map((name) =>
			link({ id: `link-${name}`, name, device: `dev-${name}` })
		),
		devices: [
			device({ id: "dev-studio", name: "studio", os: "macos" }),
			device({ id: "dev-tower", name: "tower", os: "windows" }),
			device({ id: "dev-desk", name: "desk", os: "linux" }),
			device({ id: "dev-pi", name: "pi", os: "windows" }),
			device({ id: "dev-box-studio", name: "box-studio", os: "linux" }),
		],
	}),
});

describe("the paired computer's system", () => {
	it("is its own device's, found by name", () => {
		expect(computerOs(view, MAC)).toBe("macos");
		expect(computerOs(view, PC)).toBe("windows");
	});

	it("is unknown until the view has that device", () => {
		expect(computerOs(view, UNSEEN)).toBeUndefined();
		expect(computerOs(view, { ...MAC, devices: MAC.devices.slice(1) })).toBeUndefined();
	});
});

describe("the words for the paired computers", () => {
	it("keep Mac on an iPhone and say computer on Android before any is known", () => {
		expect(unknownWording("ios")).toBeUndefined();
		expect(unknownWording("android")).toBe("linux");
		expect(computerWording(view, [], "ios")).toBeUndefined();
		expect(computerWording(view, [], "android")).toBe("linux");
		expect(computerWording(view, [UNSEEN], "android")).toBe("linux");
	});

	it("follow the computers' one system", () => {
		expect(computerWording(view, [MAC], "android")).toBeUndefined();
		expect(computerWording(view, [PC], "ios")).toBe("windows");
		expect(computerWording(view, [LINUX], "ios")).toBe("linux");
		expect(computerWording(view, [PC, UNSEEN, BY_HAND], "ios")).toBe("windows");
	});

	it("say computer for computers of different systems", () => {
		expect(computerWording(view, [MAC, PC], "ios")).toBe("linux");
	});

	it("leave out the devices added by hand", () => {
		expect(computerWording(view, [MAC, BY_HAND], "ios")).toBeUndefined();
	});
});

describe("text that names the paired computer", () => {
	afterEach(() => {
		setComputerWording(undefined);
		setInterfaceOs(null);
	});

	it("names the Mac for a Mac, whatever the phone", () => {
		setInterfaceOs("android");
		setComputerWording(undefined);
		expect(tc("Not allowed. Allow it on the Mac.")).toBe("Not allowed. Allow it on the Mac.");
		expect(onTheComputer()).toBe("On the Mac");
	});

	it("names a PC or a computer for the others", () => {
		setComputerWording("windows");
		expect(tc("Pair with another Mac")).toBe("Pair with another PC");
		expect(onTheComputer()).toBe("On the PC");
		expect(
			tc("{{devices}} stay, since another Mac lists them.", { devices: "a", count: 1 })
		).toBe("a stays, since another PC lists it.");
		setComputerWording("linux");
		expect(tc("Paired Macs")).toBe("Paired computers");
		expect(onTheComputer()).toBe("On the computer");
		expect(pairNote(null, [PC])).toBe(
			"This code adds a computer. Your other computers stay paired."
		);
		expect(forgetWords(PC, [PC, MAC]).detail).toContain(
			"box-tower stays, since another computer lists it."
		);
	});

	it("reads the phone's own forms where the desktop's say this PC", () => {
		const run = () =>
			tcOwn("Run this in Terminal on the Mac", {
				windows: "Run this in a terminal on the PC",
				linux: "Run this in a terminal on the computer",
			});
		setInterfaceOs("android");
		expect(run()).toBe("Run this in Terminal on the Mac");
		setComputerWording("windows");
		expect(run()).toBe("Run this in a terminal on the PC");
		setComputerWording("linux");
		expect(run()).toBe("Run this in a terminal on the computer");
		setComputerWording("android");
		expect(run()).toBe("Run this in a terminal on the computer");
	});
});
