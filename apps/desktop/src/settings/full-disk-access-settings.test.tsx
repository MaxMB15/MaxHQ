// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { InvokeArgs } from "@tauri-apps/api/core";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { FolderBrowserDialog } from "@/paths/folder-browser";
import type { FullDiskAccess } from "@maxhq/shared/bindings";
import { DEVBOX, MAC } from "@maxhq/shared/data/mock-view";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

import {
	accessStatus,
	asksBeforeReading,
	FullDiskAccessSection,
	maxdLine,
} from "./full-disk-access-settings";
import { pageCardId, settingsOf } from "./store";

const app = globalThis as { isTauri?: boolean };

const MAC_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";

/** What the app answers, and the calls the page made. */
let access: FullDiskAccess;
const calls: [string, InvokeArgs | undefined][] = [];

beforeEach(() => {
	app.isTauri = true;
	access = { granted: false, separate_maxd: null };
	calls.length = 0;
	vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_AGENT);
	mockIPC((command, args) => {
		calls.push([command, args]);
		switch (command) {
			case "full_disk_access":
				return access;
			case "open_full_disk_access_settings":
				return null;
		}
	});
});

afterEach(() => {
	cleanup();
	clearMocks();
	vi.restoreAllMocks();
	delete app.isTauri;
});

const sent = (command: string) => calls.filter(([name]) => name === command);

describe("the folders macOS asks about", () => {
	it("are disks, Desktop, Documents and Downloads, and what's in Library", () => {
		const home = "/Users/me";
		for (const path of [
			"/Volumes/Backup",
			"/Volumes/Backup/photos",
			"/Users/me/Desktop",
			"/Users/me/Documents/plans",
			"/Users/me/Downloads/",
			"/Users/me/Library/Containers/some.app",
		])
			expect(asksBeforeReading(path, home), path).toBe(true);
		for (const path of [
			"/",
			"/Volumes",
			"/Users/me",
			"/Users/me/Library",
			"/Users/me/Code/Desktop",
			"/Users/meow/Desktop",
			"/Users/other/Documents",
			"/tmp",
		])
			expect(asksBeforeReading(path, home), path).toBe(false);
	});

	it("are only disks when the device didn't say where home is", () => {
		expect(asksBeforeReading("/Volumes/Backup", null)).toBe(true);
		expect(asksBeforeReading("/Users/me/Desktop", null)).toBe(false);
	});
});

describe("the card's words", () => {
	it("say On, Off, or that macOS didn't say", () => {
		expect(accessStatus(null)).toBe("Checking…");
		expect(accessStatus({ granted: true, separate_maxd: null })).toBe("On");
		expect(accessStatus({ granted: false, separate_maxd: null })).toBe("Off");
		expect(accessStatus({ granted: null, separate_maxd: null })).toBe("macOS didn't say");
	});

	it("name a maxd outside the app, which needs a switch of its own", () => {
		expect(maxdLine({ granted: true, separate_maxd: null })).toBe(
			"One switch covers MaxHQ, this Mac's maxd and the agents they start."
		);
		expect(maxdLine({ granted: true, separate_maxd: "/opt/maxd" })).toContain(
			"runs from /opt/maxd, outside MaxHQ"
		);
	});
});

describe("the Full Disk Access card", () => {
	it("names the trade before the button, and opens System Settings", async () => {
		render(<FullDiskAccessSection />);
		const card = within(screen.getByRole("region", { name: "Full Disk Access" }));
		expect(await card.findByRole("status")).toHaveTextContent("Off");

		const trade = card.getByText(/agents can read anything your account can/);
		const button = card.getByRole("button", { name: "Open System Settings" });
		expect(
			trade.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();
		expect(trade).toHaveTextContent("including Mail, Messages and browser data");
		expect(trade).toHaveTextContent("macOS asks once for each folder");

		fireEvent.click(button);
		await waitFor(() => expect(sent("open_full_disk_access_settings")).toHaveLength(1));
	});

	it("says On once macOS gives it, reading again when the window comes back", async () => {
		render(<FullDiskAccessSection />);
		expect(await screen.findByRole("status")).toHaveTextContent("Off");
		access = { granted: true, separate_maxd: null };
		act(() => {
			window.dispatchEvent(new Event("focus"));
		});
		await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("On"));
		expect(
			screen.getByText("One switch covers MaxHQ, this Mac's maxd and the agents they start.")
		).toBeInTheDocument();
	});

	it("says when this Mac's maxd needs a switch of its own", async () => {
		access = { granted: true, separate_maxd: "/opt/tools/maxd" };
		render(<FullDiskAccessSection />);
		expect(await screen.findByText(/runs from \/opt\/tools\/maxd/)).toBeInTheDocument();
	});

	it("shows nothing off a Mac", () => {
		vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
		const { container } = render(<FullDiskAccessSection />);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("the folder browser on this Mac", () => {
	/** The browser for `device`, open at `start`, and the app's services. */
	const browse = (device: string, start: string) => {
		let services: Services | undefined;
		const Probe = () => {
			services = useServices();
			const [open, setOpen] = useState(true);
			return (
				<FolderBrowserDialog
					device={device}
					start={start}
					open={open}
					onOpenChange={setOpen}
					onChoose={() => {}}
				/>
			);
		};
		render(
			<ServicesProvider
				source={mockSource({ now: () => NOW, tick: false })}
				ui={createUiStore()}
			>
				<Probe />
			</ServicesProvider>
		);
		return () => services!;
	};

	it("leads from a folder macOS asks about to the card", async () => {
		const services = browse(MAC, "~/Desktop");
		const link = await screen.findByRole("button", { name: "Full Disk Access settings" });
		expect(
			screen.getByText(/macOS asks once before MaxHQ reads a folder like this/)
		).toBeInTheDocument();
		fireEvent.click(link);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(settingsOf(services()).getState()).toMatchObject({
			open: true,
			reveal: pageCardId("full-disk-access"),
		});
	});

	it("says nothing once MaxHQ has Full Disk Access", async () => {
		access = { granted: true, separate_maxd: null };
		browse(MAC, "~/Desktop");
		await screen.findByRole("listbox", { name: "Folders" });
		await waitFor(() => expect(sent("full_disk_access")).not.toHaveLength(0));
		expect(screen.queryByRole("button", { name: "Full Disk Access settings" })).toBeNull();
	});

	it("says nothing about a folder macOS doesn't ask about, or another device's", async () => {
		browse(MAC, "~/Code");
		await screen.findByRole("option", { name: /scratch/ });
		expect(screen.queryByRole("button", { name: "Full Disk Access settings" })).toBeNull();
		cleanup();
		browse(DEVBOX, "~/code");
		await screen.findByRole("option", { name: /scratch/ });
		expect(screen.queryByRole("button", { name: "Full Disk Access settings" })).toBeNull();
		expect(sent("full_disk_access")).toHaveLength(0);
	});
});
