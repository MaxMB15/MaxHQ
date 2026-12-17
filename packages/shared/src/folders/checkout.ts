// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether a folder on a device is a git checkout or in one, which its
// `maxd` tells from listings: a folder's entry in the one above it says
// whether it's the top of a checkout. Only a project with a remote says so
// on its own.

import { useEffect, useState } from "react";

import type { DeviceId, FolderCheckout } from "../bindings";
import { MENU_DELAY_MS } from "../composer/menu";
import { baseName, isAbsolutePath, parentOf } from "./path";
import type { FolderCalls } from "./requests";

type Lists = Pick<FolderCalls, "listFolder">;

/** A folder on a device. */
export type FolderAt = { readonly device: DeviceId; readonly path: string };

/**
 * What a listing of the folder above says about the one at `path`: the
 * checkout it's the top of, if it is, and the device's home. Null when the
 * listing doesn't come, when it may have left the folder out, and for a
 * root.
 */
export const checkoutAt = async (
	calls: Lists,
	device: DeviceId,
	path: string
): Promise<{ readonly checkout: FolderCheckout | null; readonly home: string | null } | null> => {
	const parent = parentOf(path);
	if (parent === null) return null;
	const name = baseName(path);
	// Asked by name, so a folder past where a big listing ends still comes.
	const result = await calls
		.listFolder(device, parent, { files: false, hidden: true, filter: name })
		.catch(() => null);
	if (result?.status !== "ok" || result.data.status !== "listed") return null;
	const { entries, home, truncated } = result.data.listing;
	const checkout = entries.find((e) => e.name === name)?.checkout ?? null;
	return checkout === null && truncated ? null : { checkout, home };
};

/**
 * Whether the folder is in a git checkout, as its top or anywhere below
 * it. It looks no higher than the device's home folder. Null when the
 * device can't say.
 */
export const inCheckout = async (
	calls: Lists,
	{ device, path }: FolderAt
): Promise<boolean | null> => {
	for (let at: string | null = path; at !== null; at = parentOf(at)) {
		if (parentOf(at) === null) return false;
		const found = await checkoutAt(calls, device, at);
		if (found === null) return null;
		if (found.checkout !== null) return true;
		if (at === found.home) return false;
	}
	return false;
};

/**
 * The same for the folder a form shows, once you stop typing it. Null with
 * no folder, until its device answers, and when it can't say.
 */
export const useInCheckout = (calls: Lists, at: FolderAt | null): boolean | null => {
	const key = at && isAbsolutePath(at.path) ? `${at.device}\n${at.path}` : null;
	const [found, setFound] = useState<{ key: string; inside: boolean | null } | null>(null);
	useEffect(() => {
		if (key === null) return;
		const cut = key.indexOf("\n");
		let live = true;
		const timer = setTimeout(() => {
			const folder = { device: key.slice(0, cut), path: key.slice(cut + 1) };
			void inCheckout(calls, folder).then((inside) => {
				if (live) setFound({ key, inside });
			});
		}, MENU_DELAY_MS);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [calls, key]);
	return found !== null && found.key === key ? found.inside : null;
};
