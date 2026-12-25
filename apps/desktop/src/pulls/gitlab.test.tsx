// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Shell } from "@/App";
import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import type { PullDetail, PullKey } from "@maxhq/shared/bindings";
import { MAC } from "@maxhq/shared/data/mock-view";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { detail } from "@maxhq/shared/test/pulls";
import { createUiStore } from "@maxhq/shared/ui/store";

const HOST = "gitlab.example.com";
const PAGE = `https://${HOST}/group/sub/app/-/merge_requests/12`;
const MR: PullKey = { repo: "group/sub/app", number: 12, host: HOST, forge: "gitlab" };

/** Merge request !12 on the GitLab, as maxd reads it. */
const mr = (over: Parameters<typeof detail>[1] = {}): PullDetail => {
	const pr = detail(12, { url: PAGE, title: "Nested groups", ...over });
	return { ...pr, summary: { ...pr.summary, key: MR } };
};

/**
 * The app with merge request !12 open beside the main area, read on this
 * Mac, which first signs in to the GitLab with `readOnly` as given, or
 * not at all.
 */
const showMr = async (signIn: "acts" | "reads" | "none", pr: PullDetail = mr()) => {
	const source = mockSource({ now: () => NOW, tick: false });
	vi.spyOn(source, "getPull").mockResolvedValue({
		status: "ok",
		data: { status: "pull", pull: pr },
	});
	vi.spyOn(source, "pullChecks").mockResolvedValue({
		status: "ok",
		data: { status: "pull_checks", state: "none", checks: [] },
	});
	if (signIn !== "none") {
		await source.setForgeToken(MAC, "gitlab", HOST, "test-not-a-real-token", {
			read_only: signIn === "reads",
		});
	}
	const ui = createUiStore();
	ui.getState().openPull({ key: MR, device: MAC });
	render(
		<FixedNow value={NOW}>
			<ServicesProvider source={source} ui={ui}>
				<Shell />
			</ServicesProvider>
		</FixedNow>
	);
	const panel = await screen.findByRole("complementary", { name: "Merge request !12" });
	await within(panel).findByRole("heading", { name: /Nested groups/ });
	return { source, panel };
};

describe("a GitLab merge request in the viewer", () => {
	it("reads in GitLab's words and opens the page maxd read", async () => {
		const { panel } = await showMr("acts");
		expect(within(panel).getByRole("heading", { name: /Nested groups/ })).toHaveTextContent(
			"!12"
		);
		for (const link of within(panel).getAllByRole("link", { name: /Open on GitLab/ }))
			expect(link).toHaveAttribute("href", PAGE);
		expect(within(panel).queryByText(/GitHub/)).toBeNull();
		expect(
			within(panel).getByRole("button", { name: "Close the merge request" })
		).toBeVisible();

		fireEvent.click(within(panel).getByRole("tab", { name: "Checks" }));
		expect(
			await within(panel).findByText("No pipeline on this merge request")
		).toBeInTheDocument();
	});

	it("merges and approves through this Mac's sign-in to the host", async () => {
		const { source, panel } = await showMr("acts");
		const action = vi.spyOn(source, "pullAction").mockResolvedValue({
			status: "ok",
			data: { status: "done" },
		});
		const approve = within(panel).getByRole("button", { name: "Approve" });
		expect(approve).toBeEnabled();
		await act(async () => fireEvent.click(approve));
		await waitFor(() =>
			expect(action).toHaveBeenCalledWith(MR.repo, 12, { action: "approve" }, "abc123", {
				host: HOST,
				forge: "gitlab",
			})
		);
	});

	it("hides Merge and Approve for a sign-in that only reads, and says why", async () => {
		const { panel } = await showMr("reads");
		expect(within(panel).queryByRole("button", { name: "Approve" })).toBeNull();
		expect(
			within(panel).getByText(
				`Your sign-in to ${HOST} only reads. Sign in again without Read only to merge and approve here.`
			)
		).toBeInTheDocument();
		expect(within(panel).getAllByRole("link", { name: "Open on GitLab" })[0]).toHaveAttribute(
			"href",
			PAGE
		);
		// It can't comment from here either.
		expect(within(panel).queryByRole("region", { name: "Review" })).toBeNull();
		fireEvent.click(within(panel).getByRole("tab", { name: "Conversation" }));
		expect(await within(panel).findByRole("link", { name: /Reply on GitLab/ })).toHaveAttribute(
			"href",
			PAGE
		);
	});

	it("asks for a sign-in to the host, not to GitHub, when there's none", async () => {
		const { panel } = await showMr("none", mr({ mergeable: "unknown" }));
		expect(
			within(panel).getByText(`Sign in to ${HOST} in Settings to merge and approve here.`)
		).toBeInTheDocument();
		expect(within(panel).getByText("GitLab is still checking for conflicts.")).toBeVisible();
	});
});
