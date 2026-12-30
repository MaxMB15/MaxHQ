// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";

const renderApp = (scenario = "places") => {
	const source = mockSource({ now: () => NOW, tick: false, scenario });
	const setOwn = vi.spyOn(source, "setProjectOwn");
	const setHidden = vi.spyOn(source, "setProjectHidden");
	render(
		<FixedNow value={NOW}>
			<App source={source} />
		</FixedNow>
	);
	return { setOwn, setHidden };
};

const nav = () => screen.getByRole("navigation", { name: "Agents" });
const region = (name: string) => within(nav()).queryByRole("region", { name });
const row = () => within(nav()).findByRole("button", { name: /^Other places/ });

beforeEach(() => localStorage.clear());
afterEach(() => {
	vi.restoreAllMocks();
});

describe("other places", () => {
	it("gather in one closed row, which says how many there are", async () => {
		renderApp();
		// The repository opened in a terminal, and every temporary folder as one.
		expect(await row()).toHaveTextContent(/2$/);
		expect(await row()).toHaveAttribute("aria-expanded", "false");
		expect(region("recipes")).toBeNull();
		expect(region("MaxHQ")).toBeInTheDocument();

		fireEvent.click(await row());
		expect(region("recipes")).toBeInTheDocument();
		expect(region("Temporary folders")).toBeInTheDocument();
	});

	it("are every one a project with a maxd that keeps no list", async () => {
		renderApp("places_old");
		await waitFor(() => expect(region("scratchpad")).toBeInTheDocument());
		expect(within(nav()).queryByRole("button", { name: /^Other places/ })).toBeNull();
	});

	it("become a project of yours with Add, and go with Ignore", async () => {
		const { setOwn, setHidden } = renderApp();
		fireEvent.click(await row());
		fireEvent.click(
			within(nav()).getByRole("button", { name: "Add recipes to your projects" })
		);
		expect(setOwn).toHaveBeenCalledWith("place-proj-recipes", true);
		await waitFor(async () => expect(await row()).toHaveTextContent(/1$/));
		expect(region("recipes")).toBeInTheDocument();

		fireEvent.click(within(nav()).getByRole("button", { name: "More for recipes" }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Move to Other places" }));
		expect(setOwn).toHaveBeenLastCalledWith("place-proj-recipes", false);
		fireEvent.click(await within(nav()).findByRole("button", { name: "Ignore recipes" }));
		expect(setHidden).toHaveBeenCalledWith("place-proj-recipes", true);
		await waitFor(() => expect(region("recipes")).toBeNull());
	});

	it("keep the device names in line with your projects'", async () => {
		renderApp();
		fireEvent.click(await row());
		const header = (name: string) =>
			within(region(name)!).getByRole("button", { name: new RegExp(`^${name}`) });
		// A project and a place each have two buttons of 20 px beside the name...
		for (const [name, labels] of [
			["MaxHQ", ["New agent in MaxHQ", "More for MaxHQ"]],
			["recipes", ["Add recipes to your projects", "Ignore recipes"]],
		] as const) {
			expect(header(name)).not.toHaveClass("pr-12");
			for (const label of labels)
				expect(within(region(name)!).getByRole("button", { name: label })).toHaveClass(
					"size-5"
				);
		}
		// ...and a group without a project keeps that room.
		expect(header("Temporary folders")).toHaveClass("pr-12");
	});

	it("say once what they are", async () => {
		renderApp();
		await row();
		fireEvent.click(within(nav()).getByRole("button", { name: "Got it" }));
		expect(within(nav()).queryByRole("button", { name: "Got it" })).toBeNull();
	});

	it("take back a project an agent added", async () => {
		const { setOwn } = renderApp();
		await waitFor(() => expect(region("orbit")).toBeInTheDocument());
		const orbit = within(region("orbit")!);
		expect(orbit.getByText("Added by Build login flow")).toBeInTheDocument();
		fireEvent.click(orbit.getByRole("button", { name: "Take orbit out of the sidebar" }));
		expect(setOwn).toHaveBeenCalledWith("place-proj-orbit", false);
		await waitFor(() => expect(region("orbit")).toBeNull());
	});
});
