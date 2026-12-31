// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { DEFAULT_APPROVAL_PREFS, setApprovalPrefs } from "@/app/approval-prefs";
import { mockSource } from "@/data/mock-source";
import type { ActionOutcome, Entity, RunGate } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore, type SidebarMode } from "@maxhq/shared/ui/store";

import { openRunGate, openRunGateNow, resetRunGateOpen } from "./run-gate-store";
import {
	gate,
	GATE_TITLE as TITLE,
	review,
	RUN_URL,
	SIGNED_IN,
	withEntities,
	withGates,
} from "./run-gate-testing";

const renderApp = (gates: RunGate[], mode: SidebarMode = "projects") => {
	const source = withGates(mockSource({ now: () => NOW, tick: false }), gates);
	const ui = createUiStore();
	ui.getState().setMode(mode);
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	return { source, ui };
};

afterEach(() => {
	cleanup();
	resetRunGateOpen();
});

describe("the sidebar's runs that wait for your review", () => {
	it("lists each run with how long it has waited, in both modes", async () => {
		renderApp([gate()]);
		const list = await screen.findByRole("region", { name: "1 run waiting for your review" });
		const row = within(list).getByRole("button", { name: new RegExp(`^${TITLE}`) });
		expect(row).toHaveTextContent("12m");
		expect(row).toHaveAttribute("aria-expanded", "false");
		cleanup();

		renderApp([gate()], "devices");
		expect(
			await screen.findByRole("region", { name: "1 run waiting for your review" })
		).toBeInTheDocument();
	});

	it("opens a card with the run's facts and a link to review it on GitHub", async () => {
		renderApp([gate()]);
		const row = await screen.findByRole("button", { name: new RegExp(`^${TITLE}`) });
		fireEvent.click(row);
		expect(row).toHaveAttribute("aria-expanded", "true");
		const card = screen.getByRole("region", { name: TITLE });
		expect(card).toHaveTextContent("octo/app");
		expect(card).toHaveTextContent("Release · release.yml · Run #58");
		const starter = within(card).getByText("Started by").nextElementSibling;
		expect(starter).toHaveTextContent(/^octo$/);
		expect(card).toHaveTextContent("v0.1.12 4f1c2a9 chore(release): v0.1.12");
		expect(card).toHaveTextContent("macos-signing · reviewers: octo");
		expect(card).toHaveTextContent("sign-macos, sign-fleet, sign-android +3 more");
		expect(card).toHaveTextContent("12 min, on devbox");
		const link = within(card).getByRole("link", { name: "Review on GitHub" });
		expect(link).toHaveAttribute("href", RUN_URL);
		expect(link).toHaveAttribute("target", "_blank");

		// A second click closes it.
		fireEvent.click(row);
		expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
	});

	it("says when GitHub won't let you review it", async () => {
		renderApp([gate({ you_may_review: false, reviewers: ["ops"] })]);
		fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${TITLE}`) }));
		expect(screen.getByRole("region", { name: TITLE })).toHaveTextContent(
			"GitHub doesn't let you review this run, so someone else has to: ops."
		);
	});

	it("opens the card the bell or a notification asks for", async () => {
		renderApp([
			gate(),
			gate({ id: "0199a7c2-0000-7000-8000-0000000000e2", environment: "production" }),
		]);
		await screen.findByRole("region", { name: "2 runs waiting for your review" });
		act(() => openRunGate("0199a7c2-0000-7000-8000-0000000000e2"));
		const card = await screen.findByRole("region", {
			name: "app v0.1.12 waits for production",
		});
		expect(card).toBeInTheDocument();
		expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
		expect(openRunGateNow()).toBe("0199a7c2-0000-7000-8000-0000000000e2");
	});

	it("opens a gate's card from a click on its notification", async () => {
		const source = withGates(mockSource({ now: () => NOW, tick: false }), [gate()]);
		let focus: (agent: string) => void = () => {};
		Object.assign(source, {
			onFocusAgent: async (onFocus: typeof focus) => {
				focus = onFocus;
				return () => {};
			},
		});
		const ui = createUiStore();
		render(
			<FixedNow value={NOW}>
				<App source={source} ui={ui} />
			</FixedNow>
		);
		await screen.findByRole("region", { name: "1 run waiting for your review" });
		const selected = ui.getState().selectedAgent;
		// The notification names the gate where an agent would be.
		act(() => focus(gate().id));
		expect(await screen.findByRole("region", { name: TITLE })).toBeInTheDocument();
		expect(ui.getState().selectedAgent).toBe(selected);
	});

	it("folds a run you dismiss under a quiet line, where it goes back", async () => {
		const waiting = renderApp([gate()]);
		const dismiss = vi.spyOn(waiting.source, "dismissRunGate");
		fireEvent.click(await screen.findByRole("button", { name: `Dismiss ${TITLE}` }));
		expect(dismiss).toHaveBeenCalledWith(gate().id, true);
		expect(await screen.findByText(`Dismissed ${TITLE}`)).toBeInTheDocument();
		cleanup();

		const { source } = renderApp([gate({ dismissed: true })]);
		const putBack = vi.spyOn(source, "dismissRunGate");
		const section = await screen.findByRole("region", { name: "Runs you dismissed" });
		const line = within(section).getByRole("button", { name: "1 dismissed run still waits" });
		expect(within(section).queryByText(TITLE)).toBeNull();
		fireEvent.click(line);
		// It opens as before, and the fold holds its way back.
		fireEvent.click(within(section).getByRole("button", { name: new RegExp(`^${TITLE}`) }));
		expect(within(section).getByRole("region", { name: TITLE })).toBeInTheDocument();
		fireEvent.click(line);
		expect(openRunGateNow()).toBeNull();
		expect(within(section).queryByText(TITLE)).toBeNull();
		fireEvent.click(line);
		fireEvent.click(within(section).getByRole("button", { name: "Put notification back" }));
		expect(putBack).toHaveBeenCalledWith(gate().id, false);
	});

	it("hides once no run waits", async () => {
		renderApp([]);
		await screen.findAllByRole("button", { name: /Agents|Devices/ });
		await waitFor(() =>
			expect(screen.queryByRole("region", { name: /waiting for your review/ })).toBeNull()
		);
	});
});

/** The app with `extra` in the view and the answer `said` for any gate, recording each answer. */
const renderAnswering = (
	extra: Entity[],
	said: ActionOutcome = { status: "run_gate_answered", outcome: "approved" }
) => {
	const answers: [string, string, string][] = [];
	const source: DataSource = {
		...withEntities(mockSource({ now: () => NOW, tick: false }), extra),
		answerRunGate: async (id, answer, comment) => {
			answers.push([id, answer, comment]);
			return { status: "ok", data: said };
		},
	};
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	return answers;
};

const GATE: Entity = { entity: "run_gate", ...gate() };

// jsdom lays nothing out and has no scrollIntoView. Which part each call asks for tells.
const intoView = vi.fn<(this: Element, options?: ScrollIntoViewOptions | boolean) => void>();
beforeAll(() => {
	Element.prototype.scrollIntoView = intoView;
});
afterAll(() => {
	delete (Element.prototype as Partial<Element>).scrollIntoView;
});

/** Opens the sample gate's card. */
const openCard = async () => {
	fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${TITLE}`) }));
	return screen.getByRole("region", { name: TITLE });
};

describe("an open card in the sidebar", () => {
	it("takes no room from the agents and New agent past half the sidebar", async () => {
		renderAnswering([GATE, SIGNED_IN]);
		const card = await openCard();
		const nav = screen.getByRole("navigation", { name: "Agents" });
		const waiting = [...nav.children].find((part) => part.contains(card))!;
		expect(waiting).toHaveClass("max-h-1/2");
		expect(waiting).toContainElement(screen.getByRole("region", { name: /agents need you$/ }));
		expect(waiting).not.toContainElement(screen.getByRole("searchbox"));
		expect(nav.lastElementChild).toHaveTextContent(/^New agent/);
		// The cards scroll apart from Needs you, which stays in sight under them.
		const cards = card.closest("[data-slot=scroll-area-viewport]")!;
		expect(cards).not.toContainElement(within(nav).getByText("Needs you"));
	});

	it("keeps its row and its answers in sight as it scrolls", async () => {
		renderAnswering([GATE, SIGNED_IN]);
		const card = await openCard();
		const answersOf = (name: string) =>
			within(card).getByRole("button", { name }).parentElement;
		expect(screen.getByRole("button", { name: new RegExp(`^${TITLE}`) })).toHaveClass(
			"sticky",
			"top-0"
		);
		expect(answersOf("Approve")).toHaveClass("sticky", "bottom-0");
		fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
		expect(answersOf("Approve and start")).toHaveClass("sticky", "bottom-0");
	});

	it("scrolls to its card as it opens, and to what an answer does before you send it", async () => {
		renderAnswering([GATE, SIGNED_IN]);
		const row = await screen.findByRole("button", { name: new RegExp(`^${TITLE}`) });
		intoView.mockClear();
		const card = await openCard();
		expect(intoView.mock.contexts).toEqual([row.parentElement]);
		expect(row.parentElement).toContainElement(card);

		intoView.mockClear();
		const focused = vi.spyOn(HTMLElement.prototype, "focus");
		fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
		// From its first line, also in a sidebar too low for the whole step.
		expect(intoView.mock.contexts).toEqual([within(card).getByRole("form")]);
		expect(intoView).toHaveBeenCalledWith({ block: "start" });
		expect(within(card).getByLabelText("Comment for GitHub")).toHaveFocus();
		expect(focused).toHaveBeenLastCalledWith({ preventScroll: true });
		focused.mockRestore();
	});
});

describe("approving and rejecting a run from its card", () => {
	afterEach(() => setApprovalPrefs(DEFAULT_APPROVAL_PREFS));

	it("approves after a second step that names what it starts, with your comment", async () => {
		const answers = renderAnswering([GATE, SIGNED_IN]);
		const card = await openCard();
		fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
		expect(answers).toEqual([]);
		const step = within(card).getByRole("form", {
			name: "Approve macos-signing for app v0.1.12?",
		});
		expect(step).toHaveTextContent(
			"Approving starts 6 jobs in macos-signing for app v0.1.12 at 4f1c2a9. Jobs in this environment can read its secrets"
		);
		expect(step).toHaveTextContent(
			"On a public repository, anyone can read your review and its comment."
		);
		fireEvent.change(within(step).getByLabelText("Comment for GitHub"), {
			target: { value: "  Ship it  " },
		});
		fireEvent.click(within(step).getByRole("button", { name: "Approve and start" }));
		await waitFor(() => expect(answers).toEqual([[gate().id, "approve", "Ship it"]]));
	});

	it("cancels the step without sending anything", async () => {
		const answers = renderAnswering([GATE, SIGNED_IN]);
		const card = await openCard();
		fireEvent.click(within(card).getByRole("button", { name: "Reject" }));
		const step = within(card).getByRole("form", {
			name: "Reject macos-signing for app v0.1.12?",
		});
		expect(step).toHaveTextContent("Rejecting fails the 6 jobs that wait in macos-signing");
		fireEvent.click(within(step).getByRole("button", { name: "Cancel" }));
		expect(within(card).queryByRole("form")).toBeNull();
		expect(answers).toEqual([]);
	});

	it("says plainly why GitHub didn't take it", async () => {
		const answers = renderAnswering([GATE, SIGNED_IN], {
			status: "run_gate_answered",
			outcome: "not_granted",
		});
		const card = await openCard();
		fireEvent.click(within(card).getByRole("button", { name: "Reject" }));
		fireEvent.click(within(card).getByRole("button", { name: "Reject the run" }));
		const why = await within(card).findByRole("alert");
		expect(why).toHaveTextContent("The GitHub App can't review deployments yet.");
		// Beside the answers, which stay in sight as the card scrolls.
		const reject = within(card).getByRole("button", { name: "Reject" });
		expect(why.parentElement).toBe(reject.parentElement);
		expect(answers).toEqual([[gate().id, "reject", ""]]);
	});

	it("sends at once with no comment when this Mac doesn't ask first", async () => {
		setApprovalPrefs({ confirm: false });
		const answers = renderAnswering([GATE, SIGNED_IN]);
		const card = await openCard();
		fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
		await waitFor(() => expect(answers).toEqual([[gate().id, "approve", ""]]));
		expect(within(card).queryByRole("form")).toBeNull();
	});

	it("runs or leaves a GitLab manual job, with no comment, in GitLab's words", async () => {
		const title = "app main waits for you to run deploy-staging";
		const manual: Entity = {
			entity: "run_gate",
			...gate({
				forge: "gitlab",
				host: "gitlab.com",
				repo: "group/app",
				kind: "manual_job",
				environment: "deploy-staging",
				run: { ...gate().run, workflow: "", path: null, number: 12, ref_name: "main" },
				jobs: ["deploy-staging"],
				job_count: 1,
				reviewers: [],
				url: "https://gitlab.com/group/app/-/jobs/88",
			}),
		};
		const signedIn: Entity = {
			entity: "credential",
			id: "c-gitlab",
			device: "dev-devbox",
			kind: {
				type: "gitlab_user",
				host: "gitlab.com",
				url: "https://gitlab.com",
				login: "octo",
				method: "token",
				read_only: false,
				client_id: null,
				custom_ca: false,
				version: null,
				expires_at: null,
			},
			stored_at: NOW,
			problem: null,
		};
		const answers = renderAnswering([manual, signedIn], {
			status: "run_gate_answered",
			outcome: "left",
		});
		fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${title}`) }));
		const card = screen.getByRole("region", { name: title });
		expect(card).toHaveTextContent("Pipeline #12");
		expect(within(card).getByRole("link", { name: /Open on GitLab/ })).toHaveAttribute(
			"href",
			"https://gitlab.com/group/app/-/jobs/88"
		);
		fireEvent.click(within(card).getByRole("button", { name: "Leave" }));
		const step = within(card).getByRole("form", {
			name: "Leave deploy-staging for app main waiting?",
		});
		expect(step).toHaveTextContent("GitLab can't turn down a manual job");
		expect(within(step).queryByRole("textbox")).toBeNull();
		fireEvent.click(within(step).getByRole("button", { name: "Leave it waiting" }));
		await waitFor(() => expect(answers).toEqual([[gate().id, "reject", ""]]));
	});

	it("offers no buttons where the watching device can't answer as you", async () => {
		renderAnswering([GATE]);
		const card = await openCard();
		expect(within(card).queryByRole("button", { name: "Approve" })).toBeNull();
		expect(card).toHaveTextContent("Sign in to GitHub on devbox to approve or reject here.");
		cleanup();
		resetRunGateOpen();

		renderAnswering([{ entity: "run_gate", ...gate({ you_may_review: false }) }, SIGNED_IN]);
		const refused = await openCard();
		expect(within(refused).queryByRole("button", { name: "Approve" })).toBeNull();
	});

	it("shows the review in the gate's place, with the run's jobs as they move", async () => {
		renderAnswering([{ entity: "run_review", ...review() }]);
		const list = await screen.findByRole("region", { name: "Runs you answered" });
		const row = within(list).getByRole("button", { name: /app v0\.1\.12 for macos-signing/ });
		fireEvent.click(row);
		const card = screen.getByRole("region", { name: "app v0.1.12 for macos-signing" });
		expect(card).toHaveTextContent("Approved by octo from MaxHQ, 1 min ago");
		expect(card).toHaveTextContent("Running: 1 of 3 jobs done");
		const jobs = within(card).getByRole("list", { name: "Jobs" });
		expect(
			within(jobs)
				.getAllByRole("listitem")
				.map((each) => each.textContent)
		).toEqual(["sign-macos", "sign-fleet", "publish"]);
		expect(within(card).getByRole("link", { name: "Open on GitHub" })).toHaveAttribute(
			"href",
			RUN_URL
		);
	});
});
