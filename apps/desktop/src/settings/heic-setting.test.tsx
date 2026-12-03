// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { InvokeArgs } from "@tauri-apps/api/core";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { noticesOf } from "@/sidebar/notices";
import { createUiStore } from "@maxhq/shared/ui/store";

import { HeicRow } from "./heic-setting";

const app = globalThis as { isTauri?: boolean };

/** The pretend app: what it holds, the calls made, and why a change fails. */
const fake = {
	on: true as boolean | null,
	calls: [] as [string, InvokeArgs | undefined][],
	fails: null as string | null,
};

const fakeApp = (on: boolean | null) => {
	app.isTauri = true;
	fake.on = on;
	fake.calls = [];
	fake.fails = null;
	mockIPC((command, args) => {
		fake.calls.push([command, args]);
		switch (command) {
			case "heic_to_jpeg":
				return fake.on;
			case "set_heic_to_jpeg":
				if (fake.fails) throw { kind: "failed", message: fake.fails };
				fake.on = (args as { on: boolean }).on;
				return null;
		}
	});
};

afterEach(() => {
	clearMocks();
	delete app.isTauri;
});

const renderRow = async (on: boolean | null) => {
	fakeApp(on);
	let services: Services | undefined;
	const Grab = () => {
		services = useServices();
		return null;
	};
	await act(async () => {
		render(
			<ServicesProvider source={mockSource({ tick: false })} ui={createUiStore()}>
				<Grab />
				<HeicRow />
			</ServicesProvider>
		);
	});
	return services!;
};

const toggle = () => screen.getByRole("switch", { name: "Convert HEIC photos to JPEG" });

const click = (control: HTMLElement) =>
	act(async () => {
		fireEvent.click(control);
		await Promise.resolve();
	});

describe("the HEIC switch", () => {
	it("is on as the app keeps it, says what off does, and saves a change", async () => {
		await renderRow(true);
		expect(toggle()).toBeChecked();
		expect(
			screen.getByText(/Off sends it as it is, and that agent can't read it/)
		).toBeInTheDocument();

		await click(toggle());
		expect(toggle()).not.toBeChecked();
		expect(fake.calls.filter(([name]) => name === "set_heic_to_jpeg")).toEqual([
			["set_heic_to_jpeg", { on: false }],
		]);
	});

	it("is left out where no photo converts", async () => {
		await renderRow(null);
		expect(screen.queryByRole("switch")).toBeNull();
	});

	it("goes back and says why when the app can't save it", async () => {
		const services = await renderRow(true);
		fake.fails = "the database is locked";
		await click(toggle());
		expect(toggle()).toBeChecked();
		expect(noticesOf(services).store.getState().failures).toEqual([
			"Couldn't change the HEIC setting: the database is locked",
		]);
	});
});
