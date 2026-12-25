// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The messages the app left the screen with before they went. A message
// gets about half a minute to go then, and one that didn't make it stays in
// its box, so the app says which when it next opens. They're in a file, as
// the phone may close the app meanwhile. Then the app can't know whether
// the message went, and says to look.

import type { AgentId } from "@maxhq/shared/bindings";
import { type PrefStorage, storedValue } from "@maxhq/shared/lib/kept-pref";
import { t } from "@maxhq/shared/i18n";
import { listInWords } from "@maxhq/shared/status/format";

type Unsent = {
	readonly agent: AgentId;
	/** The agent's title, to say which message it was. */
	readonly title: string;
	/** Whether it surely didn't go, rather than that the app closed on the way. */
	readonly sure: boolean;
};

const read = (text: string | null): readonly Unsent[] => {
	const kept: unknown = text === null ? [] : JSON.parse(text);
	return Array.isArray(kept)
		? kept.filter(
				(each): each is Unsent =>
					typeof each?.agent === "string" && typeof each.title === "string"
			)
		: [];
};

export type UnsentMessages = {
	/** The app leaves the screen while a message to `agent` is on its way. */
	readonly leave: (agent: AgentId, title: string) => void;
	/** The message ran out of time, so it stays in its box. */
	readonly cut: (agent: AgentId) => void;
	/** The message went, or its box says why it didn't. */
	readonly settle: (agent: AgentId) => void;
	/**
	 * Says which messages didn't go, once each, as the app opens. One that
	 * `sending` says is still on its way isn't over yet.
	 */
	readonly tell: (
		sending: (agent: AgentId) => boolean,
		say: (text: string, why: string) => void
	) => void;
};

export const createUnsent = (storage: PrefStorage): UnsentMessages => {
	const stored = storedValue<readonly Unsent[]>({
		storage,
		read,
		write: (value) => JSON.stringify(value),
		what: () => t("the messages on their way"),
	});
	let now = stored.load();
	const set = (next: readonly Unsent[]) => {
		if (next.length === 0 && now.length === 0) return;
		now = next;
		stored.save(next);
	};
	const without = (agent: AgentId) => now.filter((each) => each.agent !== agent);
	return {
		leave: (agent, title) => set([...without(agent), { agent, title, sure: false }]),
		cut: (agent) =>
			set(now.map((each) => (each.agent === agent ? { ...each, sure: true } : each))),
		settle: (agent) => set(without(agent)),
		tell: (sending, say) => {
			const over = now.filter(({ agent }) => !sending(agent));
			set(now.filter(({ agent }) => sending(agent)));
			// A new notice takes the place of the last, so one says them all.
			const [first] = over;
			if (!first) return;
			const titles = over.map(({ title }) => title);
			if (over.every(({ sure }) => sure)) {
				say(
					t("Not sent: {{titles}}", { titles: listInWords(titles) }),
					t(
						"The phone closed MaxHQ's connection before the message went. It's still in the box."
					)
				);
			} else {
				say(
					t("Check what you sent: {{titles}}", { titles: listInWords(titles) }),
					t(
						"MaxHQ closed while the message was on its way. If it isn't in the conversation, send it again from the box."
					)
				);
			}
		},
	};
};
