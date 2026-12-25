// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you do to a PR from one of its parts, one thing at a time: it goes
// out as you, a note says how it went, and what was read of every PR is
// dropped, so the screens read it again.

import { useState } from "react";

import type { PullKey, Timestamp } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { useNow } from "@maxhq/shared/lib/clock";
import type { PullActed } from "@maxhq/shared/pulls/act";
import { useActing } from "@maxhq/shared/pulls/acting";
import { reviewerAt } from "@maxhq/shared/pulls/devices";
import type { Acted } from "@maxhq/shared/pulls/review";
import type { ViewState } from "@maxhq/shared/view/replica";

import { useServices, useSteadyView } from "../../services";
import { dropPulls } from "./read";

/** Something to do, given what it goes through and the view it's judged by. */
export type Doing = (source: DataSource, view: ViewState, now: Timestamp) => Promise<PullActed>;

export const usePullAct = <What extends string>() => {
	const { source, view } = useServices();
	const { note, follow } = useActing();
	const [busy, setBusy] = useState<What | null>(null);
	/** Does `doing`, which `what` names while it's on its way. Resolves with whether it went through. */
	const act = async (what: What, doing: Doing, did?: Acted): Promise<boolean> => {
		setBusy(what);
		const went = await follow(doing(source, view.getState().view, Date.now()), did);
		setBusy(null);
		dropPulls();
		return went;
	};
	return { note, busy, act };
};

/** The login you comment on and review the PR as, or null while you can't from here. */
export const useReviewer = (key: PullKey): string | null =>
	reviewerAt(useSteadyView(), useNow(5000), key);
