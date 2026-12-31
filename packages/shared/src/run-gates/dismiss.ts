// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Dismissing a run that waits for your review: it leaves the bell, the badge
// and the notifications on every device, and still waits. Its card folds
// under one line below the others, where you put it back. The device that
// watches keeps that until the run moves on.

import type { RunGate } from "../bindings";
import { whyNot } from "../data/failure";
import { t } from "../i18n";
import { takesPutBack } from "../notices/dismiss";
import { type InboxNotices, offerBack, showFailure } from "../ui/inbox-notice";
import type { ViewState } from "../view/replica";

/** Whether the device that watches keeps a dismissed gate. */
export const canDismissGate = (view: ViewState, gate: RunGate): boolean =>
	takesPutBack(view, gate.device);

/**
 * Dismisses a gate, or puts it back, and leaves a notice whose Undo does
 * the other. `title` is its card's.
 */
export const dismissGate = async (
	notices: InboxNotices,
	gate: RunGate,
	title: string,
	dismissed = true
): Promise<void> => {
	const send = async (on: boolean): Promise<boolean> => {
		const reason = whyNot(await notices.source.dismissRunGate(gate.id, on));
		if (reason === null) return true;
		const words = on
			? t("Couldn't dismiss {{them}}", { them: title })
			: t("Couldn't put {{them}} back", { them: title });
		showFailure(notices, reason ? `${words}. ${reason}.` : `${words}.`);
		return false;
	};
	if (!(await send(dismissed))) return;
	const text = dismissed
		? t("Dismissed {{them}}", { them: title })
		: t("Put {{them}} back", { them: title });
	offerBack(notices, text, () => void send(!dismissed));
};

/** The line the runs you dismissed fold under. */
export const dismissedRunsText = (count: number): string =>
	t("{{count, number}} dismissed run still waits", { count });
