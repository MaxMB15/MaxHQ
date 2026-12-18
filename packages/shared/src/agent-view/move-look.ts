// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the Move dialog asks about the work in the agent's folder before you
// move it: both devices say what would go along and where it lands, again
// each time you pick another place. The move is held to what they said, so
// Move waits for it. A place that has to be made first comes with that
// already.

import { useCallback, useEffect, useState } from "react";

import type { Agent, AgentId, DeviceId, MoveTo, MoveWork } from "../bindings";
import type { DataSource } from "../data/source";
import { dispatcherDevice } from "../dispatch/reach";
import { t } from "../i18n";
import { MENU_DELAY_MS } from "../composer/menu";
import type { ViewState } from "../view/replica";

import { useMakeLook } from "./make-look";
import { agentDevice, type MoveChoices, moveForm, type MoveForm } from "./move-agent";

/** How the look at the work stands. */
export type MoveLook =
	/** There's nothing to look at yet, or nothing picked to move to. */
	| { readonly state: "none" }
	/** Both devices are being asked. */
	| { readonly state: "looking" }
	/** What they said. An app sends it back with the move. */
	| { readonly state: "known"; readonly work: MoveWork }
	/** The Mac's maxd is too old to ask, and leaves the work where it is. */
	| { readonly state: "older" }
	/** One of them couldn't say, and why. */
	| { readonly state: "failed"; readonly reason: string };

/** What a dialog shows while the devices are asked, or null once they said. */
export const lookWords = (look: MoveLook): string | null =>
	look.state === "looking" ? t("Looking at the work in its folder…") : null;

const NONE: MoveLook = { state: "none" };
const LOOKING: MoveLook = { state: "looking" };

/** The look at a move of `agent` from `from` to `to`, and a way to ask again. */
export const useMoveLook = (
	source: Pick<DataSource, "lookAtMove">,
	home: DeviceId | null,
	agent: AgentId,
	from: DeviceId | null,
	to: MoveTo | null
): { readonly look: MoveLook; readonly again: () => void } => {
	const [tries, setTries] = useState(0);
	const [found, setFound] = useState<{ key: string; look: MoveLook } | null>(null);
	// The mode it runs in there says nothing of its work.
	const ask =
		home !== null && from !== null && to !== null
			? JSON.stringify({ home, from, to: { ...to, mode: null } })
			: null;
	const key = ask === null ? null : `${tries} ${agent} ${ask}`;
	useEffect(() => {
		if (key === null || ask === null) return;
		let live = true;
		const done = (look: MoveLook) => {
			if (live) setFound({ key, look });
		};
		const asked = JSON.parse(ask) as { home: DeviceId; from: DeviceId; to: MoveTo };
		const timer = setTimeout(() => {
			source.lookAtMove(asked.home, agent, asked.from, asked.to).then(
				(work) => done(work === null ? { state: "older" } : { state: "known", work }),
				(error: unknown) =>
					done({
						state: "failed",
						reason:
							error instanceof Error && error.message
								? error.message
								: t("Couldn't look at its work."),
					})
			);
		}, MENU_DELAY_MS);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [source, agent, ask, key]);
	const again = useCallback(() => setTries((n) => n + 1), []);
	if (key === null) return { look: NONE, again };
	return { look: found?.key === key ? found.look : LOOKING, again };
};

/** The Move dialog as it stands, with what the devices say of it. */
export type AskedMove = {
	/** The device that runs the app and moves the agent. */
	readonly home: DeviceId | null;
	/** The device the agent is on. */
	readonly from: DeviceId | null;
	readonly form: MoveForm;
	readonly look: MoveLook;
	/** Looks at the work again. */
	readonly again: () => void;
	/** What becomes of the work in its folder, once that's known. */
	readonly work: MoveWork | null;
	/** Whether the devices said enough for the move to go. */
	readonly ready: boolean;
};

/**
 * The Move dialog for what you picked so far. It asks the devices what the
 * move would do with the agent's work and, unless `makes` is off, what could
 * be made when the agent's project isn't there.
 */
export const useMoveForm = (
	source: Pick<DataSource, "lookAtMove" | "lookAtMake">,
	view: ViewState,
	agent: Agent,
	choices: MoveChoices,
	now: number,
	makes = true
): AskedMove => {
	const home = dispatcherDevice(view);
	const from = agentDevice(view, agent);
	const { wanted } = moveForm(view, agent, choices, now);
	const form = moveForm(view, agent, choices, now, useMakeLook(source, makes ? wanted : null));
	const there = useMoveLook(source, home, agent.id, from, form.makes ? null : form.to);
	const look: MoveLook = form.makes ? { state: "known", work: form.makes.work } : there.look;
	return {
		home,
		from,
		form,
		look,
		again: there.again,
		work: look.state === "known" ? look.work : null,
		// The move is held to what both devices said, so it waits for that.
		ready: look.state === "known" || look.state === "older",
	};
};
