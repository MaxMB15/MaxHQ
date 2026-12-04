// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent tools' reads, shared by every screen that shows them: every
// device's permissions and access keys, and the defaults a new permission
// starts with. A change asks for them all again, and so does a device
// saying its permissions changed.

import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { useServices, useView } from "@/app/services";
import type { Permission } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import type { ViewState } from "@maxhq/shared/view/replica";

const PERMISSIONS = "permissions";
const KEYS = "access-keys";
const DEFAULTS = "agent-defaults";

/** The read of every connected device's permissions, for a hook or a one-off fetch. */
export const permissionsQuery = (source: DataSource) => ({
	queryKey: [PERMISSIONS],
	queryFn: () => source.listPermissions(null),
});

/**
 * When each device's permissions last changed, as its agent controls say,
 * in one string: a card's answer or a right given for a time ending
 * changes it.
 */
const changedStamp = (view: ViewState): string =>
	[...view.tables.agent_controls.values()]
		.map((controls) => `${controls.device}:${controls.changed_at ?? ""}`)
		.sort()
		.join(",");

/** The stamp each query client last read the permissions under. */
const readUnder = new WeakMap<QueryClient, string>();

/**
 * Every connected device's permissions, each once. They're read again
 * when a device says one changed, once however many parts show them.
 */
export const usePermissions = () => {
	const { source } = useServices();
	const queries = useQueryClient();
	const stamp = useView((s) => changedStamp(s.view));
	useEffect(() => {
		const last = readUnder.get(queries);
		readUnder.set(queries, stamp);
		if (last !== undefined && last !== stamp)
			void queries.invalidateQueries({ queryKey: [PERMISSIONS] });
	}, [queries, stamp]);
	return useQuery(permissionsQuery(source));
};

const NONE: readonly Permission[] = [];

/** The permissions once read, or none before then or when the read failed. */
export const usePermissionList = (): readonly Permission[] => {
	const permissions = usePermissions().data;
	return permissions?.status === "ok" ? permissions.data : NONE;
};

/** Every connected device's access keys. */
export const useKeys = () => {
	const { source } = useServices();
	return useQuery({ queryKey: [KEYS], queryFn: () => source.listKeys(null) });
};

/** The limits and depth a new permission starts with. */
export const useAgentDefaults = () => {
	const { source } = useServices();
	return useQuery({ queryKey: [DEFAULTS], queryFn: () => source.agentDefaults() });
};

/** Asks for the permissions, keys and defaults again after a change. */
export const useRefreshAgentTools = () => {
	const queries = useQueryClient();
	return () =>
		Promise.all(
			[PERMISSIONS, KEYS, DEFAULTS].map((key) =>
				queries.invalidateQueries({ queryKey: [key] })
			)
		);
};
