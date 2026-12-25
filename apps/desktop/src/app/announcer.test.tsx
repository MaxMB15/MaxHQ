// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { fakeSource, heldAgent, installBrowserFakes } from "@/composer/testing";
import type { Activity } from "@maxhq/shared/bindings";
import { entities, link, workspace } from "@maxhq/shared/test/build";
import { REPLY_MS } from "@maxhq/shared/view/news";

import { Announcer } from "./announcer";

beforeEach(() => {
	installBrowserFakes();
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => void vi.useRealTimers());

const show = async () => {
	const agent = heldAgent({ title: "Fix the header", activity: { state: "busy" } });
	const { source } = fakeSource({
		agent,
		links: [link({ id: "mac", device: "dev-mac" })],
		more: entities({ workspaces: [workspace({ id: agent.workspace })] }),
	});
	let services: Services;
	const Window = () => {
		services = useServices();
		return <Announcer />;
	};
	const { container } = render(
		<ServicesProvider source={source}>
			<Window />
		</ServicesProvider>
	);
	await act(async () => {});
	// The agent's state, as a delta from its device changes it.
	const turns = (activity: Activity) =>
		act(() => {
			services.view.setState(({ view }) => {
				const next = { entity: "agent" as const, ...agent, activity };
				const agents = new Map(view.tables.agent).set(agent.id, next);
				return { view: { ...view, tables: { ...view.tables, agent: agents } } };
			});
			vi.advanceTimersByTime(REPLY_MS);
		});
	const region = container.querySelector("[aria-live]")!;
	return { turns, region };
};

describe("the window's live region", () => {
	it("says once that an agent finished, and again the next time", async () => {
		const { turns, region } = await show();
		expect(region).toHaveAttribute("aria-live", "polite");
		expect(region).toHaveTextContent("");
		turns({ state: "done_unread" });
		expect(region).toHaveTextContent(/^Fix the header. Finished its turn$/);
		const first = region.firstElementChild;
		turns({ state: "idle" });
		expect(region.children).toHaveLength(1);

		turns({ state: "busy" });
		turns({ state: "done_unread" });
		expect(region.children).toHaveLength(2);
		// The words already said stay as they are, so they aren't said again.
		expect(region.firstElementChild).toBe(first);
	});
});
