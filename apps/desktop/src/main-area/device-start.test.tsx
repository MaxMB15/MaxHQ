// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { DeviceLink, MacService } from "@maxhq/shared/bindings";

import { DeviceStart } from "./device-start";

const link = {
	id: "link-mini",
	name: "mac-mini",
	device: "dev-mini",
	route: { type: "ssh", host: "mac-mini" },
} as DeviceLink;

const show = (over: Partial<MacService> = {}, at: DeviceLink = link) =>
	render(
		<DeviceStart
			link={at}
			service={{ starts: "login", desktop: false, filevault: false, macos: 26, ...over }}
		/>
	);

describe("when a Mac's maxd starts", () => {
	it("shows the command that has it start with the Mac once you ask", () => {
		show();
		const section = screen.getByRole("region", { name: "When maxd starts on mac-mini" });
		expect(section).toHaveTextContent("After you log in");
		expect(section).not.toHaveTextContent("sudo");
		expect(section).not.toHaveTextContent("Before anyone logs in");

		fireEvent.click(within(section).getByRole("button", { name: "Start with the Mac" }));
		expect(
			within(section).getByText("sudo ~/.local/bin/maxd service start-at boot")
		).toBeVisible();
		expect(section).toHaveTextContent("It runs maxd there once as an admin");
		expect(within(section).getByRole("button", { name: "Copy command" })).toBeVisible();
		expect(section).toHaveTextContent("macOS keeps the login keychain locked");
	});

	it("shows the way back and what a login is missing for", () => {
		show({ starts: "boot" });
		const section = screen.getByRole("region");
		expect(section).toHaveTextContent("When the Mac starts");
		expect(section).toHaveTextContent("Not tested yet:");
		fireEvent.click(within(section).getByRole("button", { name: "Start after a login" }));
		expect(
			within(section).getByText("sudo ~/.local/bin/maxd service start-at login")
		).toBeVisible();
	});

	it("says what FileVault does to a restart", () => {
		show({ filevault: true });
		expect(screen.getByRole("region")).toHaveTextContent(
			"nothing starts on mac-mini until someone unlocks its disk"
		);
	});

	it("leaves a Mac with the app to the app", () => {
		const { container, unmount } = show({ desktop: true });
		expect(container).toHaveTextContent("maxd comes with the MaxHQ app");
		expect(screen.queryByRole("button")).toBeNull();
		unmount();
		// This Mac's own page has its maxd section for that.
		const here = show({ desktop: true }, { ...link, route: { type: "local" } });
		expect(here.container).toBeEmptyDOMElement();
	});
});
