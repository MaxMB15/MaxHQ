// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// "Edit from here", the same on the desktop and the phone: which agents go
// back to one of your messages and why one can't now, what maxd says going
// back would do, going back with the files you picked, carrying on with
// files a stop of maxd left halfway, undoing it, and opening what was left.
// When some files stayed, the answer is kept for the app to name them. The
// words for what a plan says are in rewind-words.ts and rewind-files.ts.

import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import {
	type AgentId,
	type ItemId,
	REWIND_SINCE,
	type RewindPick,
	type RewindPlan,
	type Rewound,
	type RewoundFiles,
	type TurnId,
} from "../bindings";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import { reasonOf } from "../lib/outcome";
import type { ViewState } from "../view/replica";
import { agentDeviceName, dispatcherHomes, isDispatcher, linkForDevice } from "../view/select";
import type { ViewStore } from "../view/store";
import { type Attempt, createAttempts } from "./attempts";
import { type RewoundHow, worthTelling } from "./rewind-files";

/**
 * Whether an agent can be taken back to a message at all: a lead agent
 * MaxHQ runs, whatever its vendor, that didn't move away. The dispatcher's
 * plans ran already, so it can't.
 */
export const canRewind = (view: ViewState, id: AgentId): boolean => {
	const agent = view.tables.agent.get(id);
	return (
		agent !== undefined &&
		agent.parent === null &&
		agent.control === "held" &&
		!agent.moved?.to &&
		!isDispatcher(dispatcherHomes(view), agent)
	);
};

const needsUpdate = (view: ViewState, id: AgentId): string =>
	t("Update maxd on {{device}} to edit from here.", { device: agentDeviceName(view, id) });

/**
 * Why an agent can't go back right now, or null when it can as far as the
 * view tells. maxd has the last word, and its refusal shows in the dialog.
 */
export const rewindBlocked = (view: ViewState, id: AgentId): string | null => {
	const agent = view.tables.agent.get(id);
	const device = agent && view.tables.workspace.get(agent.workspace)?.device;
	const protocol = device ? (linkForDevice(view, device)?.protocol ?? null) : null;
	if (protocol !== null && protocol < REWIND_SINCE) return needsUpdate(view, id);
	switch (agent?.activity.state) {
		case "busy":
		case "busy_in_subagents":
		case "starting":
			return t("This agent is working. Wait for its turn to end, or stop it first.");
		case "needs_input":
			return t("This agent waits for you. Answer it, or stop the turn first.");
		default:
			return null;
	}
};

/** What going back would do, or why the agent can't. */
export type RewindRead =
	| { readonly plan: RewindPlan; readonly refused?: undefined }
	| { readonly refused: string; readonly plan?: undefined };

/** Asks maxd what taking an agent back to just before a message would do. */
export const readRewind = async (
	source: DataSource,
	view: ViewState,
	agent: AgentId,
	turn: TurnId
): Promise<RewindRead> => {
	try {
		const plan = await source.readRewind(agent, turn);
		return plan === null ? { refused: needsUpdate(view, agent) } : { plan };
	} catch (error) {
		return { refused: reasonOf(error) };
	}
};

/** What taking an agent back to a message would do, or null while maxd is asked. */
export const useRewindRead = (
	source: DataSource,
	view: ViewStore,
	agent: AgentId,
	turn: TurnId
): RewindRead | null => {
	const [read, setRead] = useState<RewindRead | null>(null);
	useEffect(() => {
		let over = false;
		void readRewind(source, view.getState().view, agent, turn).then((found) => {
			if (!over) setRead(found);
		});
		return () => {
			over = true;
		};
	}, [source, view, agent, turn]);
	return read;
};

/** What came of files that went back or came back, for the app to say when some stayed. */
export type RewoundNews = {
	readonly agent: AgentId;
	readonly how: RewoundHow;
	readonly files: RewoundFiles;
};

type Held = { readonly news: RewoundNews | null };

const news = new WeakMap<DataSource, StoreApi<Held>>();

const newsOf = (source: DataSource): StoreApi<Held> => {
	let store = news.get(source);
	if (!store) {
		store = createStore<Held>(() => ({ news: null }));
		news.set(source, store);
	}
	return store;
};

// Keeps what came of the files when it needs saying, in place of what was kept.
const tell = (source: DataSource, agent: AgentId, how: RewoundHow, rewound: Rewound): void => {
	const { files } = rewound;
	if (files && worthTelling(files)) newsOf(source).setState({ news: { agent, how, files } });
};

// What's kept for `agent`, or for any agent without one.
const newsFor = ({ news: told }: Held, agent: AgentId | undefined): RewoundNews | null =>
	told && (agent === undefined || told.agent === agent) ? told : null;

/** What came of the files the last time some stayed, of `agent` or of any, until it's dismissed. */
export const rewoundNews = (source: DataSource, agent?: AgentId): RewoundNews | null =>
	newsFor(newsOf(source).getState(), agent);

/** The same, for a view to follow. */
export const useRewoundNews = (source: DataSource, agent?: AgentId): RewoundNews | null =>
	useStore(newsOf(source), (held) => newsFor(held, agent));

/** Forgets what came of the files, once the app has said it. */
export const dismissRewoundNews = (source: DataSource): void =>
	newsOf(source).setState({ news: null });

/** Why an agent couldn't go back, or what became of the files that were to go along. */
export type WentBack =
	| { readonly refused: string; readonly files?: undefined }
	| { readonly refused?: undefined; readonly files: RewoundFiles | null };

/**
 * Takes an agent back to just before a message, with the files `pick`
 * names. Without it every file stays, as from a maxd too old to put any
 * back. Gives why it couldn't, or what became of the files.
 */
export const goBack = async (
	source: DataSource,
	view: ViewState,
	agent: AgentId,
	turn: TurnId,
	pick?: RewindPick
): Promise<WentBack> => {
	try {
		const went = await (pick
			? source.rewindAgent(agent, turn, pick)
			: source.rewindAgent(agent, turn));
		if (went === null) return { refused: needsUpdate(view, agent) };
		tell(source, agent, "back", went);
		return { files: went.files };
	} catch (error) {
		return { refused: reasonOf(error) };
	}
};

// One at a time for each line, whether it undoes, finishes or opens.
const lines = createAttempts();

const keyOf = (agent: AgentId, marker: ItemId): string => `${agent} ${marker}`;

/**
 * Undoes the last time an agent was taken back, at its line `marker`, and
 * gives what became of the files that come back with it. Null when it
 * couldn't, with the refusal kept for the line.
 */
export const undoRewind = (
	source: DataSource,
	view: ViewState,
	agent: AgentId,
	marker: ItemId
): Promise<Rewound | null> =>
	lines.run(source, keyOf(agent, marker), async () => {
		const undone = await source.undoRewind(agent);
		if (undone === null) throw new Error(needsUpdate(view, agent));
		tell(source, agent, "undo", undone);
		return undone;
	});

/**
 * Puts back the rest of the files that a stop of maxd left halfway, at the
 * line `marker`. Null when it couldn't, with the refusal kept for the line.
 */
export const finishRewind = (
	source: DataSource,
	view: ViewState,
	agent: AgentId,
	marker: ItemId
): Promise<Rewound | null> =>
	lines.run(source, keyOf(agent, marker), async () => {
		const done = await source.finishRewind(agent);
		if (done === null) throw new Error(needsUpdate(view, agent));
		tell(source, agent, "finish", done);
		return done;
	});

/**
 * Opens what an agent left at the line `marker` as a new agent, and gives
 * its ID. Null when it couldn't, with the refusal kept for the line.
 */
export const openRewound = (
	source: DataSource,
	view: ViewState,
	agent: AgentId,
	marker: ItemId
): Promise<AgentId | null> =>
	lines.run(source, keyOf(agent, marker), async () => {
		const made = await source.openRewound(agent, marker);
		if (made !== null) return made;
		throw new Error(needsUpdate(view, agent));
	});

/** How undoing or opening at a line stands, or null when there's nothing to say. */
export const useRewindLine = (source: DataSource, agent: AgentId, marker: ItemId): Attempt | null =>
	lines.useAttempt(source, keyOf(agent, marker));

/** The words for going back, in the interface's language. */
export const REWIND_WORDS = {
	get label() {
		return t("Edit from here");
	},
	/** The same for your last message, away from the message itself. */
	get lastMessage() {
		return t("Edit from your last message");
	},
	/** What it does, next to what a fork does. */
	get about() {
		return t(
			"Takes this agent back to before this message and puts the message in the composer to change. What came after leaves the conversation, and you can undo that until you send."
		);
	},
	get undo() {
		return t("Undo");
	},
	get open() {
		return t("Open what was here before");
	},
};
