// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { MacService } from "../bindings";
import {
	filevaultNote,
	isMacServer,
	macUninstallCommand,
	runByItsApp,
	startCommand,
} from "./mac-service";

const service = (over: Partial<MacService> = {}): MacService => ({
	starts: "login",
	desktop: false,
	filevault: null,
	macos: null,
	...over,
});

describe("a Mac's service", () => {
	it("gives each change its own command, with sudo where an admin has to", () => {
		expect(startCommand("boot")).toBe("sudo ~/.local/bin/maxd service start-at boot");
		expect(startCommand("login")).toBe("sudo ~/.local/bin/maxd service start-at login");
		expect(macUninstallCommand("boot")).toBe("sudo ~/.local/bin/maxd service uninstall");
		expect(macUninstallCommand("login")).toBe("~/.local/bin/maxd service uninstall");
	});

	it("tells a server from a Mac with the app, and neither from an older maxd", () => {
		expect([isMacServer(service()), runByItsApp(service())]).toEqual([true, false]);
		const app = service({ desktop: true });
		expect([isMacServer(app), runByItsApp(app)]).toEqual([false, true]);
		expect([isMacServer(undefined), runByItsApp(null)]).toEqual([false, false]);
	});

	it("warns about FileVault while it's on, with SSH only since macOS 26", () => {
		expect(filevaultNote(service({ macos: 26 }), "mac-mini")).toBeNull();
		expect(filevaultNote(service({ filevault: false }), "mac-mini")).toBeNull();
		const note = (macos: number | null) =>
			filevaultNote(service({ filevault: true, macos }), "mac-mini");
		expect(note(26)).toContain("at its screen or over SSH.");
		expect(note(27)).toContain("over SSH");
		expect(note(15)).not.toContain("SSH");
		expect(note(null)).not.toContain("SSH");
	});
});
