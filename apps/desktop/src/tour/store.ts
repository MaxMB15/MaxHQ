// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The window's tour: starts one, moves it on as the app and the agents
// change, and does what its buttons say. The steps and when each is done
// live in the shared package; this gives them the page, the disk and the
// commands. The sample project and what you finished are kept on this
// computer, so a tour you quit goes on where it was.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { leaveDeleted } from "@/app/delete-agents";
import { openAgent, openNextWaiting } from "@/app/open-agent";
import { type Services, useServices } from "@/app/services";
import { openViewLink } from "@/app/view-link";
import { focusActivePane, focusComposer } from "@/agent-view/pane-focus";
import { showDispatcher } from "@/header/dispatcher-panel";
import { panesOf } from "@/layout/panes";
import { focusDispatcher } from "@/layout/parts";
import type { Edges } from "@/lib/place-beside";
import { storageAt } from "@/lib/window-storage";
import { makeSampleProject, removeSampleProject } from "@/native/sample";
import { draftsOf, newAgentOf, openNewAgent } from "@/new-agent/store";
import { closePalette } from "@/palette/store";
import { openCliSignIn } from "@/settings/cli-sign-in";
import { closeSettings } from "@/settings/store";
import { prefsOf, setPrefs } from "@/sidebar/prefs";
import type { AgentId, DeviceId, TaskId } from "@maxhq/shared/bindings";
import { failureOf } from "@maxhq/shared/data/failure";
import type { ActionResult } from "@maxhq/shared/data/source";
import { dispatchFlowOf, setDraft, startOver } from "@maxhq/shared/dispatch/flow";
import { parseViewLink } from "@maxhq/shared/guide/view-link";
import { type KeptPref, keptPref } from "@maxhq/shared/lib/kept-pref";
import { perSource } from "@maxhq/shared/lib/per-source";
import type { FormDraft } from "@maxhq/shared/new-agent/use-form";
import { TOUR_PREFS, type TourPrefs } from "@maxhq/shared/tour/prefs";
import {
	beginTour,
	currentStep,
	firstAgent,
	factsOf,
	follow,
	goBack,
	goTo,
	lookOf,
	placeOf,
	tourBlocked,
	type TourRun,
	type TourWorld,
} from "@maxhq/shared/tour/run";
import { sampleAgents, sampleChoices, sampleProject, sampleTasks } from "@maxhq/shared/tour/sample";
import type { TourMark } from "@maxhq/shared/tour/marks";
import type { TourAct, TourId, TourLook, TourPlace } from "@maxhq/shared/tour/tour";
import { t } from "@maxhq/shared/i18n";
import { all, type ViewState } from "@maxhq/shared/view/replica";
import { needsYou } from "@maxhq/shared/view/select";

import { handedOver } from "./hand-over";
import { DIALOG, fieldsInReach, marked, reachable, sidebarFoot } from "./mark";

/** What the card and the light around the control show. */
export type TourCard = {
	readonly tour: TourId;
	readonly look: TourLook;
	/** The step that's up, counted from 0 in its chapter, and how many that has: 0 between chapters. */
	readonly at: number;
	readonly of: number;
	/** Whether it's the tour's last card, which has no Skip. */
	readonly last: boolean;
	/** Whether there's a step to go back to. */
	readonly back: boolean;
	/** The lit part of the page, or null while there's nothing to press. */
	readonly spot: Edges | null;
	/** The one button in it to press, when it holds more than that. */
	readonly press: Edges | null;
	/** Whether the lit part is in a dialog, whose own backdrop dims the rest already. */
	readonly inDialog: boolean;
	/** What the card sits beside while nothing is lit, if anything. */
	readonly near: Edges | null;
	/** Where the card waits with nothing to sit beside. */
	readonly rest: Edges | null;
	/** The fields you can type in, which the card stays off if it can. */
	readonly fields: readonly Edges[];
	/** The window's size, which places the card again as it changes. */
	readonly room: { readonly width: number; readonly height: number };
	/** Whether the step's control isn't on screen, so the card offers the way there. */
	readonly lost: boolean;
	/** Whether to leave the rest of the window bright, since something else needs you. */
	readonly bright: boolean;
	readonly busy: boolean;
	readonly problem: string | null;
};

type TourState = {
	readonly run: TourRun | null;
	/** Why the tour you asked for has nothing to show now. */
	readonly refused: { readonly tour: TourId; readonly reason: string } | null;
	readonly card: TourCard | null;
};

const NONE: TourState = { run: null, refused: null, card: null };

/** How long a control may take to draw before the card says it isn't on screen. */
const DRAWN_MS = 600;

/** The marks in the dispatcher's box and the panel under it. */
const IN_DISPATCHER: ReadonlySet<TourMark> = new Set(["dispatcher", "plan", "confirm"]);

/** The storage key of what this computer remembers of the tours. */
export const TOURS_KEY = "maxhq.tours";

/** What this computer remembers of the tours, for one window. */
export const tourPrefsOf = perSource<Services, KeptPref<TourPrefs>>(() =>
	keptPref({ storage: storageAt(TOURS_KEY), ...TOUR_PREFS })
);

/** Reads what this computer remembers of the tours. */
export const useTourPrefs = <T>(select: (prefs: TourPrefs) => T): T =>
	useStore(tourPrefsOf(useServices()).store, select);

/** The device this app runs on. */
export const thisDevice = (view: ViewState): DeviceId | null =>
	all(view, "device_link").find((link) => link.route.type === "local")?.device ?? null;

const worldOf = (services: Services): TourWorld => {
	const { view } = services.view.getState();
	const { text, busy } = dispatchFlowOf(services.source).store.getState();
	return {
		view,
		now: Date.now(),
		shows: (mark) => marked(mark).length > 0,
		device: thisDevice(view),
		chosen: services.ui.getState().selectedAgent,
		sample: tourPrefsOf(services).store.getState().sample,
		box: busy ? "sending" : text.trim() ? "draft" : "empty",
	};
};

const waitingAgents = (view: ViewState): AgentId[] => needsYou(view).map(({ agent }) => agent.id);

/** A window's tour, with what its card's buttons call. */
export type Tours = {
	readonly store: StoreApi<TourState>;
	readonly start: (tour: TourId) => void;
	/** Takes in what changed on the page and in the view. */
	readonly look: () => void;
	readonly act: (act: TourAct) => Promise<void>;
	readonly back: () => void;
	/** Ends the tour early, by way of the sample project when there's one. */
	readonly skip: () => void;
	/** Asks what to do with the sample project, without the rest of the tour. */
	readonly tidy: () => void;
	/** Goes to where the step's control is. */
	readonly goThere: () => void;
	/** Puts an example in the dispatcher's box, ready to change or send. */
	readonly fill: (text: string) => void;
	/** Fills in the New agent form as it opens for the sample project. */
	readonly fillForm: () => void;
};

const createTours = (services: Services): Tours => {
	const store = createStore<TourState>(() => NONE);
	const prefs = tourPrefsOf(services);
	// The agents that waited on you as the tour began, which it isn't in the way of.
	let waited: ReadonlySet<AgentId> = new Set();
	const flow = dispatchFlowOf(services.source);
	// What the tour put in the dispatcher's box, to tell it from your own words.
	const filled = new Set<string>();
	// The New agent draft you had, for when the tour is over.
	let yours: FormDraft | null = null;
	// The control that isn't on screen, and since when.
	let gone: { readonly mark: TourMark; readonly since: number } | null = null;

	const isLost = (mark: TourMark | null, now: number): boolean => {
		if (mark !== gone?.mark) gone = mark && { mark, since: now };
		return gone !== null && now - gone.since >= DRAWN_MS;
	};

	const cardOf = (run: TourRun, world: TourWorld): TourCard => {
		const look = lookOf(run, world);
		const control = look.mark && marked(look.mark)[0];
		const spot = control ? reachable(control) : null;
		const button = look.press && marked(look.press)[0];
		const beside = look.near && marked(look.near)[0];
		const over = document.querySelector(DIALOG) !== null;
		const mine = firstAgent(world)?.id;
		return {
			tour: run.tour,
			look,
			...placeOf(run),
			last: run.at >= run.steps.length,
			back: run.at > 0 && run.at < run.steps.length,
			spot,
			press: spot && button ? reachable(button) : null,
			inDialog: control ? control.closest(DIALOG) !== null : false,
			near: beside ? reachable(beside) : null,
			rest: sidebarFoot(),
			fields: spot || beside ? fieldsInReach() : [],
			room: { width: window.innerWidth, height: window.innerHeight },
			lost: isLost(spot === null && !over ? (look.mark ?? null) : null, world.now),
			bright:
				run.tour !== "answer" &&
				waitingAgents(world.view).some((id) => id !== mine && !waited.has(id)),
			busy: run.busy,
			problem: run.problem,
		};
	};

	const show = (run: TourRun, world: TourWorld) => {
		const card = cardOf(run, world);
		const { run: before, card: shown } = store.getState();
		// Both are small, and this runs a few times a second.
		if (run === before && JSON.stringify(card) === JSON.stringify(shown)) return;
		store.setState({ run, card, refused: null });
		// The dispatcher's panel would lie over what the card points at.
		const { mark } = card.look;
		if (mark && mark !== shown?.look.mark && !IN_DISPATCHER.has(mark))
			showDispatcher(services, false);
		if (run.at !== before?.at || run.tour !== before.tour) enter(run, world);
	};

	// What a step gets ready as it comes up: what shows behind it, and the
	// request in the dispatcher's box, unless you're writing one there.
	const enter = (run: TourRun, world: TourWorld) => {
		const step = currentStep(run);
		if (step?.behind) go(step.behind);
		const wanted = step?.fill?.(factsOf(run, world));
		if (!wanted) return;
		if (world.box !== "empty" && !filled.has(flow.store.getState().text)) return;
		if (wanted.fresh) startOver(flow);
		fill(wanted.text);
	};

	const fill = (text: string) => {
		filled.add(text);
		setDraft(flow, text);
		focusDispatcher();
		handedOver();
	};

	const look = () => {
		const { run } = store.getState();
		if (!run) return;
		const world = worldOf(services);
		show(follow(run, world), world);
	};

	const move = (change: (run: TourRun, world: TourWorld) => TourRun) => {
		const { run } = store.getState();
		if (!run) return;
		const world = worldOf(services);
		show(follow(change(run, world), world), world);
	};

	const end = () => {
		const { run } = store.getState();
		if (run && run.at >= run.steps.length) {
			const { finished } = prefs.store.getState();
			if (!finished.includes(run.tour)) prefs.set({ finished: [...finished, run.tour] });
		}
		store.setState(NONE);
		if (yours) draftsOf(services).setState({ draft: yours });
		yours = null;
		// A request you didn't send isn't yours to find in the box later.
		if (filled.has(flow.store.getState().text)) setDraft(flow, "");
		filled.clear();
		focusActivePane(services);
		handedOver();
	};

	const go = (place: TourPlace) => {
		if (typeof place === "object") {
			const link = parseViewLink(place.link);
			if (link) openViewLink(services, link);
			return;
		}
		closeSettings(services);
		const world = worldOf(services);
		const { run } = store.getState();
		const agent = run?.tour === "first" ? firstAgent(world)?.id : world.chosen;
		switch (place) {
			case "projects":
				services.ui.getState().setMode("projects");
				if (!prefsOf(services).getState().open) setPrefs(services, { open: true });
				return;
			case "new-agent":
				return openNewAgent(services);
			case "dispatcher":
				return focusDispatcher();
			case "waiting":
				return void openNextWaiting(services);
			case "agent":
				if (agent) openAgent(services, agent);
				return;
			case "composer":
				if (!agent) return;
				openAgent(services, agent);
				// After the pane has given the focus to a card that waits for you.
				setTimeout(() => focusComposer(agent), 20);
				return;
			case "changes":
				if (!agent) return;
				openAgent(services, agent);
				panesOf(services).openChanges(agent);
		}
	};

	const goThere = () => {
		const { run, card } = store.getState();
		const step = run && currentStep(run);
		if (!step) return;
		go(card?.look.at ?? step.at);
		handedOver();
		const mark = card?.look.mark;
		// Once it has drawn.
		setTimeout(() => {
			if (mark) marked(mark)[0]?.scrollIntoView({ block: "nearest" });
			look();
		}, 80);
	};

	const start = (tour: TourId) => {
		closePalette(services);
		prefs.set({ told: true });
		const world = worldOf(services);
		const reason = tourBlocked(tour, world);
		if (reason !== null) {
			closeSettings(services);
			store.setState({ ...NONE, refused: { tour, reason } });
			return;
		}
		waited = new Set(waitingAgents(world.view));
		const run = follow(beginTour(tour, world), world);
		store.setState(NONE);
		show(run, world);
		const step = currentStep(run);
		const { card } = store.getState();
		if (typeof step?.at !== "object") closeSettings(services);
		if (step && (card?.look.mark === undefined || card.spot === null)) goThere();
	};

	const running = (): readonly AgentId[] => {
		const { view, device, sample } = worldOf(services);
		if (device === null || !sample) return [];
		return sampleAgents(view, device, sample.path).map(({ id }) => id);
	};

	/** The scheduled tasks the dispatcher made for the sample project. */
	const planned = (): readonly TaskId[] => {
		const { view, device, sample } = worldOf(services);
		if (device === null || !sample) return [];
		return sampleTasks(view, device, sample.path).map(({ id }) => id);
	};

	// Makes each call in turn, and throws with the reason of the first that didn't work.
	const each = async (ids: readonly string[], call: (id: string) => Promise<ActionResult>) => {
		for (const id of ids) {
			const why = failureOf(await call(id));
			if (why !== null) throw new Error(why);
		}
	};

	const deleteAgents = async () => {
		const { view } = services.view.getState();
		const agents = running();
		await each(agents, services.source.deleteAgent);
		leaveDeleted(services, view, new Set(agents));
	};

	const doing: Readonly<Record<TourAct, () => Promise<void> | void>> = {
		next: () => move((run, world) => goTo(run, run.at + 1, world)),
		finish: () => move((run, world) => goTo(run, run.steps.length, world)),
		"make-sample": async () => prefs.set({ sample: await makeSampleProject() }),
		"sign-in": () => {
			const account = firstAgent(worldOf(services))?.account;
			if (account) openCliSignIn(services, account);
		},
		"try-again": async () => {
			await deleteAgents();
			move((run, world) => ({
				...goTo(run, Math.max(0, run.steps.indexOf("open")), world),
				asked: false,
			}));
		},
		"remove-sample": async () => {
			const { view, device, sample } = worldOf(services);
			const project = sample && device && sampleProject(view, device, sample.path);
			await each(planned(), services.source.deleteTask);
			await deleteAgents();
			if (sample) await removeSampleProject(sample.path);
			// The lists of your projects would go on offering it.
			if (project) await services.source.setProjectOwn(project, false);
			prefs.set({ sample: null });
			end();
		},
		"keep-sample": async () => {
			const { device } = worldOf(services);
			if (device !== null)
				await each(planned(), (task) =>
					services.source.setTaskEnabled(device, task, false)
				);
			await each(running(), services.source.stopAgent);
			prefs.set({ sample: null });
			end();
		},
		close: end,
	};

	const act = async (id: TourAct) => {
		const { run, refused } = store.getState();
		if (refused) return end();
		if (!run || run.busy) return;
		store.setState({ run: { ...run, busy: true, problem: null } });
		look();
		let problem: string | null = null;
		try {
			await doing[id]();
		} catch (error) {
			console.warn("A tour's button didn't work", error);
			problem = error instanceof Error ? error.message : t("That didn't work. Try again.");
		}
		const { run: after } = store.getState();
		if (after) store.setState({ run: { ...after, busy: false, problem } });
		look();
	};

	return {
		store,
		start,
		look,
		act,
		goThere,
		fill,
		back: () => move(goBack),
		tidy: () => {
			start("first");
			void act("finish");
		},
		skip: () => {
			const { run } = store.getState();
			if (run?.tour === "first" && prefs.store.getState().sample) void act("finish");
			else end();
		},
		fillForm: () => {
			const { run } = store.getState();
			const { view, device, sample } = worldOf(services);
			if (run?.tour !== "first" || !sample || device === null) return;
			if (running().length > 0) return;
			const drafts = draftsOf(services);
			const { draft } = drafts.getState();
			// What you changed in it since stays.
			if (draft?.choices.path === sample.path) return;
			yours ??= draft;
			const { project } = newAgentOf(services).getState();
			drafts.setState({
				draft: { project, choices: sampleChoices(view, device, sample.path) },
			});
		},
	};
};

/** The window's tour. */
export const toursOf = perSource<Services, Tours>(createTours);

/** Starts a tour, or says why there's nothing to show it on now. */
export const startTour = (services: Services, tour: TourId): void => toursOf(services).start(tour);

/** Asks whether to take the tour's sample project away. */
export const tidySample = (services: Services): void => toursOf(services).tidy();

/** Why a tour has nothing to show now, or null when it can start. */
export const blockedNow = (services: Services, tour: TourId): string | null =>
	tourBlocked(tour, worldOf(services));

/** Reads the window's tour. */
export const useTour = <T>(select: (state: TourState) => T): T =>
	useStore(toursOf(useServices()).store, select);
