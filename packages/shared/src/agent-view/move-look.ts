// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the Move dialog asks about the work in the agent's folder before you
// move it: both devices say what would go along and where it lands, again
// each time you pick another place. The move is held to what they said, so
// Move waits for it.

import { useCallback, useEffect, useState } from "react";

import type { AgentId, DeviceId, MoveTo, MoveWork } from "../bindings";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import { MENU_DELAY_MS } from "../composer/menu";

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
