// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { DeviceRestart, LowDisk, Notice } from "../bindings";
import { device, entities, MIN, NOW } from "../test/build";
import { badgeCount, DEFAULT_BADGE_PREFS } from "../view/badge";
import { applySnapshot } from "../view/replica";

import { earlierRows } from "./inbox";
import { fullDiskRows, lowDiskClicked, lowDiskOfPush, lowDiskText } from "./low-disk";

const GB = 1e9;

const low: LowDisk = {
	at: null,
	level: "low",
	free: 18 * GB,
	total: 494 * GB,
	alerted_at: NOW - 5 * MIN,
};
const full: LowDisk = { ...low, at: "/Volumes/Work", level: "full", free: 3.24 * GB };

const viewOf = (low_disks: LowDisk[], restart: DeviceRestart | null = null) =>
	applySnapshot({
		seq: 1,
		entities: entities({
			devices: [device({ id: "dev-mac", name: "studio-mac", low_disks, restart })],
		}),
	});

const notice = (disk: LowDisk): Notice => ({
	id: 1,
	device: "dev-mac",
	agent: null,
	kind: "low_disk",
	title: "studio-mac is getting low on disk space",
	project: null,
	summary: "18 GB is free.",
	at: disk.alerted_at,
	read_at: null,
	disk,
});

describe("a disk that runs short", () => {
	it("says how short it is and how much is left", () => {
		expect(lowDiskText(low)).toBe("Getting low on disk space, with 18 GB free");
		expect(lowDiskText(full)).toBe("Nearly out of disk space, with 3.2 GB free");
	});

	it("shows in Earlier with its device once, not in the words of the push", () => {
		const [row] = earlierRows(viewOf([low]), [notice(low)], NOW, []);
		expect(row).toMatchObject({
			title: "studio-mac",
			place: "",
			what: "Getting low on disk space, with 18 GB free",
			kind: "low_disk",
			device: "dev-mac",
			agent: null,
		});
	});

	it("stays in Now and on the badge while it's nearly full, and only there", () => {
		const view = viewOf([low, full]);
		expect(fullDiskRows(view)).toMatchObject([
			{
				title: "studio-mac",
				place: "/Volumes/Work",
				what: "Nearly out of disk space, with 3.2 GB free",
				dismissible: false,
				device: "dev-mac",
			},
		]);
		expect(badgeCount(view, NOW, DEFAULT_BADGE_PREFS)).toBe(1);
		expect(earlierRows(view, [notice(full), notice(low)], NOW, [])).toHaveLength(1);

		const better = viewOf([low]);
		expect(fullDiskRows(better)).toEqual([]);
		expect(badgeCount(better, NOW, DEFAULT_BADGE_PREFS)).toBe(0);
		// A device from before low disks lists none.
		expect(fullDiskRows(viewOf([]))).toEqual([]);
	});

	it("opens from a push that names the device", () => {
		expect(lowDiskOfPush("low-disk:dev-mac")).toBe("dev-mac");
		expect(lowDiskOfPush("low-disk:")).toBeNull();
		expect(lowDiskOfPush("restart:dev-mac")).toBeNull();
	});

	it("tells a click on its notification from one on a restart's by which is newer", () => {
		const restart = { boot_id: "b2", resumed: ["a"], stopped: [] };
		expect(lowDiskClicked(viewOf([low]), "dev-mac")).toBe(true);
		expect(lowDiskClicked(viewOf([low], { ...restart, at: NOW - MIN }), "dev-mac")).toBe(false);
		expect(lowDiskClicked(viewOf([low], { ...restart, at: NOW - 9 * MIN }), "dev-mac")).toBe(
			true
		);
		expect(lowDiskClicked(viewOf([]), "dev-mac")).toBe(false);
	});
});
