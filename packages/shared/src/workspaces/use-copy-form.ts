// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The state of the form that copies a project to another device, which the
// desktop's dialog and the phone's screen draw: what you picked, the files
// git ignores in that checkout and which are ticked, why Copy is off, and
// the copy once it's on its way.

import { useEffect, useState } from "react";

import type { DeviceId, ProjectId, Workspace } from "../bindings";
import { type CopySize, copySize } from "../copy/defaults";
import type { IgnoredFile } from "../data/source";
import { useNow } from "../lib/clock";
import { all, type ViewState } from "../view/replica";
import type { Looking } from "../view/seen";

import { type CopyChoices, firstChoices, planCopy } from "./copy";
import {
	allOrNone,
	copyBlocked,
	type CopyFormChoices,
	type CopyRequest,
	listedFiles,
	type Listing,
	type ListingFor,
	listsIgnored,
	loadListing,
	openingChoices,
	type PlannedCopy,
	runCopy,
	shownListing,
	type StartedCopy,
	tickedFor,
	tickedPaths,
	type TicksFor,
	withTick,
} from "./copy-form";
import { keepMissed } from "./missed";
import { isLive } from "./state";

/** The form while you fill it in. */
export type CopyFields = {
	readonly started: null;
	readonly choices: CopyFormChoices;
	/** Changes what you picked. */
	readonly set: (change: Partial<CopyChoices>) => void;
	/** Picks another project, with its first checkout, on the same device. */
	readonly pickProject: (project: ProjectId) => void;
	/** Whether a device answers now, so it can take part. */
	readonly live: (device: DeviceId) => boolean;
	/** The checkout it copies from. */
	readonly from: Workspace | undefined;
	/** That checkout's ignored files, or why there's no list. */
	readonly shown: Listing;
	readonly files: readonly IgnoredFile[];
	readonly ticked: ReadonlySet<string>;
	/** How many files are ticked, and how much they come to. */
	readonly size: CopySize;
	readonly tick: (path: string, on: boolean) => void;
	/** Ticks every file, or none once every one is. */
	readonly tickAll: () => void;
	/** Why Copy is off, or null once it can go. */
	readonly blocked: string | null;
	readonly start: () => Promise<void>;
};

/** The form once the copy started. */
export type CopyUnderway = {
	readonly started: StartedCopy;
	/** Goes back to the form, as you left it. */
	readonly back: () => void;
};

/**
 * The form, opened for `request`. `first` gives what to send before the
 * copy, such as the Mac's git identity for a new container, if anything.
 */
export const useCopyForm = (
	{ source, view: store }: Looking,
	view: ViewState,
	request: CopyRequest,
	first?: (plan: PlannedCopy) => (() => Promise<void>) | undefined
): CopyFields | CopyUnderway => {
	const now = useNow(5000);
	const live = (id: DeviceId) => isLive(view, id, now);
	const [choices, setChoices] = useState<CopyFormChoices>(() =>
		openingChoices(view, request, live)
	);
	const [listing, setListing] = useState<ListingFor>({
		for: null,
		listing: { state: "loading" },
	});
	const [ticks, setTicks] = useState<TicksFor>({ for: null, ticked: new Set() });
	const [started, setStarted] = useState<StartedCopy | null>(null);
	const lists = listsIgnored(view, choices.from);

	// The list follows the checkout picked. A device whose maxd predates
	// copies can't list, so only the repo goes.
	useEffect(() => {
		const id = choices.from;
		if (!id || !lists) return;
		let current = true;
		void loadListing(source, id).then((listing) => {
			if (current) setListing({ for: id, listing });
		});
		return () => {
			current = false;
		};
	}, [source, choices.from, lists]);

	// The files can be many, so nothing below works them out again on each
	// step of a copy.
	if (started) return { started, back: () => setStarted(null) };

	const { from } = choices;
	const shown = shownListing(view, from, listing);
	const files = listedFiles(shown);
	const ticked = tickedFor(from, ticks, files);
	const size = copySize(files, ticked);
	const plan = planCopy(view, choices, live);
	const blocked = copyBlocked(plan, shown, size);

	const start = async () => {
		if (!plan.ok || blocked || !from) return;
		const paths = tickedPaths(files, ticked);
		const before = new Set(all(view, "workspace").map((w) => w.id));
		const placed = await runCopy(
			source,
			from,
			plan,
			paths,
			(run) => setStarted({ plan, before, files: paths.length, run }),
			first?.(plan)
		);
		keepMissed(source, store.getState().view, plan, before, placed);
	};

	return {
		started: null,
		choices,
		set: (change) => setChoices((c) => ({ ...c, ...change })),
		pickProject: (project) =>
			setChoices((c) => ({
				...c,
				project,
				...firstChoices(view, project, { device: c.device }, live),
			})),
		live,
		from: from ? view.tables.workspace.get(from) : undefined,
		shown,
		files,
		ticked,
		size,
		tick: (path, on) => setTicks({ for: from, ticked: withTick(ticked, path, on) }),
		tickAll: () => setTicks({ for: from, ticked: allOrNone(files, size) }),
		blocked,
		start,
	};
};
