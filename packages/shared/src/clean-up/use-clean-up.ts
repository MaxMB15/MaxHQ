// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device's clean-up list while it's open, on the desktop and the phone:
// it reads the list, reads it again while the device works, and sends what
// you asked for.

import { useCallback, useEffect, useRef, useState } from "react";

import type { CleanUpAnswer, CleanUpCall, CleanUpList, DeviceId } from "../bindings";
import { failureOf } from "../data/failure";
import type { Result } from "../data/request-source";
import { t } from "../i18n";

import type { CleanUpCalls } from "./clean-up";

/** How often the list is read again while the device works. */
const WORKING_EVERY = 1_500;

/** What an open list shows. */
export type CleanUpLook = {
	/** The list, or null until the device answers. */
	readonly list: CleanUpList | null;
	/** Whether something you asked for is being sent. */
	readonly busy: boolean;
	/** Why the last request failed, in words. */
	readonly error: string | null;
	/** Asks the device for something. Ask the user first where that's due. */
	readonly act: (call: CleanUpCall) => Promise<void>;
};

/** Reads `device`'s list while it's `live`, and acts on it. */
export const useCleanUp = (source: CleanUpCalls, device: DeviceId, live: boolean): CleanUpLook => {
	const [found, setFound] = useState<{ device: DeviceId; list: CleanUpList } | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// Counts the requests, so an answer that was overtaken shows nothing old.
	const asked = useRef(0);

	const ask = useCallback(
		async (call: CleanUpCall) => {
			asked.current += 1;
			const mine = asked.current;
			let answer: Result<CleanUpAnswer>;
			try {
				answer = await source.cleanUp(device, call);
			} catch (cause) {
				console.warn("Couldn't reach the clean-up", cause);
				if (asked.current === mine) setError(t("The device didn't answer. Try again."));
				return;
			}
			if (asked.current !== mine) return;
			if (answer.status === "error") {
				setError(failureOf(answer));
			} else if (answer.data.status === "listed") {
				setFound({ device, list: answer.data.list });
				setError(null);
			}
		},
		[source, device]
	);

	useEffect(() => {
		// A list that closes again at once asks for nothing.
		const first = live ? setTimeout(() => void ask({ kind: "list" })) : undefined;
		return () => {
			clearTimeout(first);
			asked.current += 1;
		};
	}, [ask, live]);

	const list = found?.device === device ? found.list : null;
	const working = live && !busy && list?.working != null;
	useEffect(() => {
		if (!working) return;
		const again = setTimeout(() => void ask({ kind: "list" }), WORKING_EVERY);
		return () => clearTimeout(again);
		// Each new list sets the next read.
	}, [ask, working, list]);

	const act = async (call: CleanUpCall) => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await ask(call);
		} finally {
			setBusy(false);
		}
	};
	return { list, busy, error, act };
};
