// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The state of the fields that clone a repository from its address, which the
// New agent form, Settings and the phone's form draw. Once the device made
// the folder's workspace, the clone shows there, with its progress, Stop and
// Retry, and `onCloning` hands it on. What you typed stays, and the fields
// come back once you remove a clone that failed, so you can mend its address.

import { useEffect, useMemo, useRef, useState } from "react";

import type { DeviceId, Workspace, WorkspaceId } from "../bindings";
import { failureLine } from "../data/failure";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";
import { deviceName } from "../view/select";

import { shownAddress } from "./address";
import {
	checkoutOf,
	type CloneChoices,
	cloneDevices,
	fillClone,
	NO_CLONE,
	planClone,
	repoSuggestions,
} from "./clone-form";

/** The fields for a clone from an address. */
export const useCloneForm = ({
	source,
	view,
	opened = false,
	onCloning,
}: {
	source: Pick<DataSource, "cloneUrl">;
	view: ViewState;
	/** Whether the fields show from the start. */
	opened?: boolean;
	/** Called once the clone's workspace shows. */
	onCloning: (workspace: Workspace) => void;
}) => {
	const [open, setOpen] = useState(opened);
	const [choices, setChoices] = useState<CloneChoices>(NO_CLONE);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	/** The workspace the device made, and it as it first showed here. */
	const [made, setMade] = useState<WorkspaceId | null>(null);
	const [landed, setLanded] = useState<Workspace | null>(null);

	// The fields go once the clone shows, and come back once it's removed.
	const shown = made === null ? undefined : view.tables.workspace.get(made);
	if (made !== null && !!shown !== (landed !== null)) {
		setLanded(shown ?? null);
		if (!shown) setMade(null);
		setBusy(false);
		setOpen(!shown);
	}
	const latest = useRef(onCloning);
	useEffect(() => {
		latest.current = onCloning;
	});
	useEffect(() => {
		if (landed) latest.current(landed);
	}, [landed]);

	const filled = useMemo(() => fillClone(view, choices), [view, choices]);
	const plan = planClone(view, filled);
	const { device, read } = filled;
	const suggestions = useMemo(() => repoSuggestions(view, device), [view, device]);
	const address = read.ok ? read.address : null;
	const have = device !== null && address ? checkoutOf(view, device, address) : undefined;

	const change = (patch: Partial<CloneChoices>) => {
		setChoices((before) => ({ ...before, ...patch }));
		setFailure(null);
	};
	const clone = async (): Promise<void> => {
		if (!plan.ok || busy) return;
		setBusy(true);
		setFailure(null);
		const result = await source.cloneUrl(plan.device, plan.url, plan.parent, plan.name);
		if (result.status === "ok" && result.data.status === "created") {
			setMade(result.data.workspace);
			return;
		}
		setFailure(failureLine(result) ?? t("It didn't start."));
		setBusy(false);
	};

	return {
		/** Whether the fields show. */
		open,
		show: setOpen,
		typed: choices.typed,
		/** Changes the address, whose name the folder takes until you type another. */
		type: (typed: string) => change({ typed }),
		device,
		devices: cloneDevices(view),
		/** Picks a device, with its own folder for checkouts. */
		pickDevice: (picked: DeviceId) => change({ device: picked, parent: null }),
		parent: filled.parent,
		typeParent: (parent: string) => change({ parent }),
		name: filled.name,
		typeName: (name: string) => change({ name }),
		suggestions,
		/** What git clones, when that isn't what you typed. */
		reads:
			address && ![address.url, shownAddress(address)].includes(choices.typed.trim())
				? address.url
				: null,
		/** Whether a password or a token was left out of the address. */
		hadSecret: address?.hadSecret ?? false,
		/** The checkout the device has already, and what to say about it. */
		have: have && {
			workspace: have,
			note: t("{{where}} has it already, in {{path}}.", {
				where: deviceName(view, have.device),
				path: have.location.path,
			}),
		},
		ready: plan.ok && !busy,
		busy,
		/** Why it can't start or didn't. Nothing while the address is empty. */
		status: failure ?? (plan.ok || choices.typed.trim() === "" ? null : plan.reason),
		failed: failure !== null,
		clone,
	};
};

/** The fields' state and what they do. */
export type CloneForm = ReturnType<typeof useCloneForm>;
