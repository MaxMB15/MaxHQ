// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Search across every agent's conversation, on every device at once. Each
// device searches its own agents, so the app asks them all and shows the
// answers as they come. Typing waits a moment before it asks, and an answer
// to anything but the latest query is dropped. maxd stops a search once
// the same app asks for another, so one for nothing stops the last.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { ConversationHit, ConversationSearch, DeviceId, Fit } from "../bindings";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import { all, type ViewState } from "../view/replica";
import { MAX_FIND_QUERY } from "./search";

/** How long typing waits before it asks, in milliseconds. */
export const CONVERSATIONS_TYPE_MS = 200;
/** How long until it asks a device that still reads conversations again, in milliseconds. */
export const CONVERSATIONS_AGAIN_MS = 1500;
/** How often it asks such a device again for one query. */
const MAX_AGAIN = 40;
/** How many letters and digits a query needs. */
const MIN_LETTERS = 3;

/** Why a device gave no answer. */
export type NoAnswer =
	/** It isn't connected. */
	| "offline"
	/** Its maxd is from before this search. */
	| "too_old"
	/** It couldn't search. */
	| "failed";

/** A device to search, by the name it goes by. */
export type SearchDevice = {
	readonly device: DeviceId;
	readonly name: string;
	readonly connected: boolean;
};

/** What the search across conversations holds. */
export type ConversationsState = {
	/** The query the rest answers, or nothing when it's too short to search for. */
	readonly query: string;
	/** The messages found so far on every device, best first. */
	readonly hits: readonly ConversationHit[];
	/** Whether more messages match than `hits` holds. */
	readonly more: boolean;
	/** Whether a device still has to answer. */
	readonly searching: boolean;
	/** The devices that couldn't answer, and why. */
	readonly missing: readonly { readonly name: string; readonly why: NoAnswer }[];
	/** How many conversations the devices still read, which a later answer has. */
	readonly unread: number;
	/** How many conversations can't be searched. */
	readonly leftOut: number;
	/** Whether a device left out its oldest messages. */
	readonly olderLeftOut: boolean;
};

/** A search for nothing. */
export const NO_SEARCH: ConversationsState = {
	query: "",
	hits: [],
	more: false,
	searching: false,
	missing: [],
	unread: 0,
	leftOut: 0,
	olderLeftOut: false,
};

/** A search across conversations. */
export type Conversations = {
	readonly store: StoreApi<ConversationsState>;
	/** Searches for what's in the field once typing pauses. */
	readonly type: (text: string) => void;
	/** Stops the search, here and on every device. */
	readonly stop: () => void;
};

/** What the devices are asked for, or nothing when it's too short or too long. */
export const conversationQuery = (text: string): string => {
	const query = text.trim();
	const letters = query.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
	return letters < MIN_LETTERS || query.length > MAX_FIND_QUERY ? "" : query;
};

/** The devices the app has a link to, once each. */
export const searchDevices = (view: ViewState): SearchDevice[] => {
	const devices = new Map<DeviceId, SearchDevice>();
	for (const link of all(view, "device_link")) {
		if (link.device === null || link.claim) continue;
		const connected = link.state.state === "connected";
		if (devices.get(link.device)?.connected || (devices.has(link.device) && !connected))
			continue;
		devices.set(link.device, { device: link.device, name: link.name, connected });
	}
	return [...devices.values()];
};

/** What a search still does and what it couldn't look at, a line for each. */
export const conversationNotes = (state: ConversationsState): string[] => {
	const without = (why: NoAnswer) =>
		state.missing
			.filter((one) => one.why === why)
			.map((one) => one.name)
			.join(", ");
	const offline = without("offline");
	const old = without("too_old");
	const failed = without("failed");
	return [
		state.searching && t("Searching conversations…"),
		state.unread > 0 &&
			t("Still reading {{count, number}} conversations", { count: state.unread }),
		offline && t("Not connected, so not searched: {{devices}}", { devices: offline }),
		old && t("Needs an update to search conversations: {{devices}}", { devices: old }),
		failed && t("Couldn't search conversations: {{devices}}", { devices: failed }),
		state.leftOut > 0 &&
			t("{{count, number}} conversations in containers not searched", {
				count: state.leftOut,
			}),
		state.olderLeftOut && t("The oldest messages aren't searched"),
	].filter((note): note is string => Boolean(note));
};

const FIT: Record<Fit, number> = { phrase: 2, words: 1, inside: 0 };

const merged = (answers: Iterable<ConversationSearch>): ConversationHit[] =>
	[...answers]
		.flatMap((answer) => answer.hits)
		.sort((a, b) => FIT[b.fit] - FIT[a.fit] || (b.at ?? 0) - (a.at ?? 0));

/** A search over the devices `devices` lists at each query. */
export const createConversations = (
	source: Pick<DataSource, "searchConversations">,
	devices: () => readonly SearchDevice[]
): Conversations => {
	const store = createStore<ConversationsState>(() => NO_SEARCH);
	// Goes up with each query, so an answer to an older one is dropped.
	let turn = 0;
	// The devices the last query went to, which a stop goes to as well.
	let asked: readonly DeviceId[] = [];
	const timers = new Set<ReturnType<typeof setTimeout>>();

	const later = (run: () => void, ms: number) => {
		const timer = setTimeout(() => {
			timers.delete(timer);
			run();
		}, ms);
		timers.add(timer);
	};

	const halt = () => {
		turn++;
		for (const timer of timers) clearTimeout(timer);
		timers.clear();
		store.setState(NO_SEARCH);
	};

	const search = (query: string) => {
		const mine = turn;
		const all = devices();
		const up = all.filter((one) => one.connected);
		asked = up.map((one) => one.device);
		const answers = new Map<DeviceId, ConversationSearch>();
		const missing = new Map<string, NoAnswer>(
			all.filter((one) => !one.connected).map((one) => [one.name, "offline"])
		);
		const waiting = new Set(asked);
		const show = () => {
			const found = [...answers.values()];
			const sum = (of: (answer: ConversationSearch) => number) =>
				found.reduce((total, answer) => total + of(answer), 0);
			store.setState({
				query,
				hits: merged(found),
				more: found.some((answer) => answer.more),
				searching: waiting.size > 0,
				missing: [...missing].map(([name, why]) => ({ name, why })),
				unread: sum((answer) => answer.unread),
				leftOut: sum((answer) => answer.left_out),
				olderLeftOut: found.some((answer) => answer.older_left_out),
			});
		};
		const ask = ({ device, name }: SearchDevice, tries: number) => {
			const settle = (why: NoAnswer | null) => {
				if (why !== null) missing.set(name, why);
				waiting.delete(device);
				show();
			};
			source.searchConversations(device, query).then(
				(answer) => {
					if (mine !== turn) return;
					if (answer === null) return settle("too_old");
					const again = answer.unread > 0 || answer.replaced;
					if (again && tries < MAX_AGAIN)
						later(
							() => ask({ device, name, connected: true }, tries + 1),
							CONVERSATIONS_AGAIN_MS
						);
					// Another window's search stopped this one, so it isn't an answer.
					if (answer.replaced) return tries < MAX_AGAIN ? undefined : settle("failed");
					answers.set(device, answer);
					settle(null);
				},
				() => {
					if (mine === turn) settle("failed");
				}
			);
		};
		show();
		for (const one of up) ask(one, 0);
	};

	const stop = () => {
		halt();
		for (const device of asked) source.searchConversations(device, "").catch(() => {});
		asked = [];
	};

	return {
		store,
		type: (text) => {
			const query = conversationQuery(text);
			if (query === "") return stop();
			halt();
			store.setState({ ...NO_SEARCH, query, searching: true });
			later(() => search(query), CONVERSATIONS_TYPE_MS);
		},
		stop,
	};
};
