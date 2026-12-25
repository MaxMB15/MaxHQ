// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When a composer asks for a suggestion, and which one it shows. It asks
// once when a turn ends, for the agent you look at, and keeps the answer,
// so going back to an agent costs nothing. While you type along with it,
// the rest stays. Type something else and it asks again, but only after you
// pause, and never twice for the same words. One request runs at a time in
// the whole app: a newer one takes its place, and an answer that comes
// after you typed on is dropped.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { AgentId, ItemId, ModelTurn } from "../bindings";
import { type Ask, askOf } from "./ask";
import { cleanSuggestion } from "./clean";
import { restOf, type Suggestion } from "./fit";
import { promptFor } from "./prompt";

/** One run of the small model. */
export type ModelRun = {
	/**
	 * What it wrote, or null when it was stopped, or when it can't or
	 * shouldn't run now, such as on low battery.
	 */
	readonly answer: Promise<string | null>;
	readonly stop: () => void;
};

/** Runs the small model over a conversation. */
export type RunModel = (turns: readonly ModelTurn[]) => ModelRun;

/** The agent's last reply, which a suggestion answers. */
export type LastReply = { readonly id: ItemId; readonly text: string };

/** Past this, what you type is a message of your own, not an answer to finish. */
const TYPED_CHARS = 200;

/** A command, or a word at the caret that opens a menu, as `@` does. */
const FOR_A_MENU = /^\s*[/!]|(?:^|\s)[@#\p{Sc}]\S*$/u;

/** Whether what's typed so far may be the start of an answer. */
const mayAnswer = (typed: string): boolean =>
	typed.length <= TYPED_CHARS && !typed.includes("\n") && !FOR_A_MENU.test(typed);

/** The agents whose suggestions stay, the latest ones. */
const KEPT_AGENTS = 50;

/** What one reply has got so far, by the words typed when it was asked. */
type Answers = {
	readonly reply: ItemId;
	readonly ask: Ask | null;
	/** Null where the model had nothing worth showing. */
	readonly byTyped: Map<string, Suggestion | null>;
	hidden: boolean;
};

const kept = new Map<AgentId, Answers>();

const answersFor = (agent: AgentId, { id, text }: LastReply): Answers => {
	const now = kept.get(agent);
	const answers =
		now?.reply === id
			? now
			: { reply: id, ask: askOf(text), byTyped: new Map(), hidden: false };
	// The latest goes last, and the oldest goes once there are too many.
	kept.delete(agent);
	kept.set(agent, answers);
	for (const old of kept.keys()) {
		if (kept.size <= KEPT_AGENTS) break;
		kept.delete(old);
	}
	return answers;
};

/** The one request that runs, in the whole app, until it's stopped. */
let running: ModelRun | null = null;

/** Stops `run` if it's still the one that runs. */
const stopRun = (run: ModelRun | null) => {
	if (run === null || run !== running) return;
	running = null;
	run.stop();
};

/** A composer as it stands. */
export type Situation = {
	/** The agent's last reply while a suggestion may show, or null. */
	readonly reply: LastReply | null;
	/**
	 * The words in the box, or null while the caret isn't after them or
	 * there's more than words, such as a file.
	 */
	readonly typed: string | null;
};

const NOTHING_YET: Situation = { reply: null, typed: null };

/** One composer's suggestions. */
export type Suggester = {
	/**
	 * The suggestion that fits what's typed, or null for none. It stays the
	 * same one while you type along, and `restOf` gives what's left of it.
	 */
	readonly shown: StoreApi<Suggestion | null>;
	/** Takes the composer as it stands, after each change to it. */
	readonly update: (now: Situation) => void;
	/** Hides suggestions until the agent's next reply. */
	readonly hide: () => void;
	/** Stops what runs. An `update` after it starts over, with the answers so far. */
	readonly dispose: () => void;
};

/** Suggestions for one agent's composer. `pause` reads the setting. */
export const createSuggester = (agent: AgentId, run: RunModel, pause: () => number): Suggester => {
	const shown = createStore<Suggestion | null>(() => null);
	let now = NOTHING_YET;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let mine: ModelRun | null = null;

	const stop = () => {
		if (timer !== null) clearTimeout(timer);
		timer = null;
		stopRun(mine);
		mine = null;
	};

	/** The latest suggestion that fits what's typed, or undefined when none was made for it. */
	const found = ({ byTyped }: Answers, typed: string): Suggestion | null | undefined => {
		let latest: Suggestion | null | undefined = byTyped.has(typed) ? null : undefined;
		for (const suggestion of byTyped.values())
			if (suggestion !== null && restOf(suggestion, typed) !== null) latest = suggestion;
		return latest;
	};

	const ask = async (answers: Answers, asked: Ask, typed: string) => {
		stopRun(running);
		const started = run(promptFor(asked, typed));
		running = started;
		mine = started;
		const raw = await started.answer.catch(() => null);
		// Stopped, so what it wrote no longer fits.
		if (running !== started) return;
		running = null;
		// One that couldn't run may be asked again.
		if (raw === null) return;
		const text = cleanSuggestion(raw, asked, typed);
		answers.byTyped.set(typed, text === null ? null : { typed, text });
		show();
	};

	const show = () => {
		const { reply, typed } = now;
		if (reply === null || typed === null) return shown.setState(null, true);
		const answers = answersFor(agent, reply);
		shown.setState(answers.hidden ? null : (found(answers, typed) ?? null), true);
	};

	const update = (next: Situation) => {
		if (next.reply?.id === now.reply?.id && next.typed === now.typed) return;
		now = next;
		stop();
		show();
		const { reply, typed } = next;
		if (reply === null || typed === null || !mayAnswer(typed)) return;
		const answers = answersFor(agent, reply);
		const { ask: asked } = answers;
		if (asked === null || answers.hidden || found(answers, typed) !== undefined) return;
		// The first one is ready as you start to type, and a later one waits for a pause.
		if (typed === "") void ask(answers, asked, typed);
		else timer = setTimeout(() => void ask(answers, asked, typed), pause());
	};

	return {
		shown,
		update,
		hide: () => {
			if (now.reply === null) return;
			answersFor(agent, now.reply).hidden = true;
			stop();
			show();
		},
		dispose: () => {
			stop();
			now = NOTHING_YET;
		},
	};
};

/** Forgets every suggestion, for when another model takes over and for tests. */
export const forgetSuggestions = (): void => {
	stopRun(running);
	kept.clear();
};
