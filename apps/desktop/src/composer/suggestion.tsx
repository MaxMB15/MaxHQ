// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The composer's side of a suggested reply: it hands the shared suggester
// the agent's last reply and the words in the box, and gives back what to
// show after the caret. Until you said whether you want suggestions, it
// offers them once an agent asked something one could answer. The model
// loads when you turn them on, not before, and with them off no reply is
// looked at.

import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";

import { useServices, useUi } from "@/app/services";
import { cn } from "@/lib/utils";
import type { AgentId, ModelState } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { askOf } from "@maxhq/shared/suggest/ask";
import type { Suggestion } from "@maxhq/shared/suggest/fit";
import { lastReplyOf } from "@maxhq/shared/suggest/last-reply";
import { createSuggester } from "@maxhq/shared/suggest/suggester";
import type { TimelineStore } from "@maxhq/shared/timeline/store";

import type { EditorChange } from "./editor";
import type { SuggestionModel } from "./native";
import { setTypingPrefs, typingPrefsOf, useTypingPrefs } from "./typing-prefs";

const NO_MODEL: SuggestionModel = {
	supported: async () => false,
	state: async () => "none",
	openSettings: async () => {},
	run: () => ({ answer: Promise.resolve(null), stop: () => {} }),
};

/** A composer's suggestion as it stands. */
export type ShownSuggestion = {
	/** The suggestion that fits what's typed, or null for none. */
	readonly shown: Suggestion | null;
	/** Hides suggestions until the agent's next reply. */
	readonly hide: () => void;
	/** Whether to offer suggestions, since one could have shown here. */
	readonly offer: boolean;
};

/** Suggestions for one agent's composer. */
export const useSuggestion = ({
	agent,
	timeline,
	draft,
	open,
	model = NO_MODEL,
}: {
	readonly agent: AgentId;
	readonly timeline: TimelineStore;
	readonly draft: EditorChange;
	/** Whether the agent waits for your message here: idle, with nothing else asking. */
	readonly open: boolean;
	readonly model: SuggestionModel | undefined;
}): ShownSuggestion => {
	const services = useServices();
	const { suggestReplies } = useTypingPrefs();
	const [suggester] = useState(() =>
		createSuggester(agent, model.run, () => typingPrefsOf(services).getState().suggestPause)
	);
	useEffect(() => suggester.dispose, [suggester]);
	// Only for the agent you're at, so other panes on screen ask nothing.
	const here = useUi(({ selectedAgent }) => selectedAgent === null || selectedAgent === agent);
	const looks = open && here && suggestReplies !== "off";
	const id = useStore(timeline, (state) => (looks ? (lastReplyOf(state)?.id ?? null) : null));
	const reply = useMemo(
		() => (id === null ? null : lastReplyOf(timeline.getState())),
		[id, timeline]
	);
	const plain = draft.segments.every((segment) => segment.type === "text");
	const typed = plain && draft.caret === draft.text.length ? draft.text : null;
	const on = suggestReplies === "on";
	useEffect(
		() => suggester.update({ reply: on ? reply : null, typed }),
		[on, reply, suggester, typed]
	);

	const undecided = suggestReplies === "ask" && reply !== null;
	const [supported, setSupported] = useState(false);
	useEffect(() => {
		if (!undecided) return;
		let live = true;
		model.supported().then(
			(yes) => live && setSupported(yes),
			() => {}
		);
		return () => {
			live = false;
		};
	}, [undecided, model]);
	const offer = useMemo(
		() => undecided && supported && askOf(reply.text) !== null,
		[undecided, supported, reply]
	);
	return { shown: useStore(suggester.shown), hide: suggester.hide, offer };
};

const BUTTON =
	"shrink-0 cursor-pointer rounded-[4px] font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";

/** What's missing when suggestions are on and the model can't run. */
export const MODEL_MISSING: Readonly<Record<Exclude<ModelState, "ready">, string>> = {
	off: "The model comes with Apple Intelligence, which is off. Turn it on in System Settings, and suggestions start by themselves.",
	preparing:
		"macOS is still downloading its model. Suggestions start by themselves once it's there.",
	none: "This Mac has no model of its own. That takes Apple silicon, macOS 26 and Apple Intelligence.",
};

/**
 * The one line that offers suggestions, until you answer it. When you turn
 * them on and the model isn't there yet, the same line says what's missing.
 */
export const SuggestionOffer = ({ model = NO_MODEL }: { model: SuggestionModel | undefined }) => {
	useI18n();
	const services = useServices();
	const [missing, setMissing] = useState<keyof typeof MODEL_MISSING | null>(null);
	const say = (suggestReplies: "on" | "off") => setTypingPrefs(services, { suggestReplies });
	const turnOn = async () => {
		const state = await model.state().catch(() => "none" as const);
		if (state === "ready") say("on");
		else setMissing(state);
	};
	const button = (label: string, onClick: () => void, first = false) => (
		<button type="button" className={cn(BUTTON, first && "text-primary")} onClick={onClick}>
			{label}
		</button>
	);
	const openSettings = () => {
		void model.openSettings().catch(() => {});
		say("on");
	};
	return (
		<div className="flex min-h-[30px] items-center gap-3 border-b border-secondary px-3 py-1.5 text-[11.5px] text-muted-foreground">
			<span className="min-w-0 flex-1" aria-live="polite">
				{missing === null
					? translate(
							"Suggest a reply here when an agent asks something? The model is part of macOS: no download, and nothing leaves this Mac."
						)
					: translate(MODEL_MISSING[missing])}
			</span>
			{missing === null && button(translate("Turn on"), () => void turnOn(), true)}
			{missing === "off" && button(translate("Open System Settings"), openSettings, true)}
			{missing === "preparing" || missing === "none"
				? button(translate("OK"), () => say(missing === "none" ? "off" : "on"), true)
				: button(translate("Not now"), () => say("off"))}
		</div>
	);
};
