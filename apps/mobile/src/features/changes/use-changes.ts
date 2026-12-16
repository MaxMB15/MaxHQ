// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent's changes on the phone, shared by its Changes screens, Details
// and More. A phone is often on a slow link, so the list is read when a
// screen that shows it opens, on a pull and when the agent's turn ends, and
// not at each file the agent changes.

import { useEffect, useMemo } from "react";

import type { AgentId, DeviceId } from "@maxhq/shared/bindings";
import { watchTurnEnds } from "@maxhq/shared/changes/follow";
import type { ChangesReader } from "@maxhq/shared/changes/reader";
import { useChanges } from "@maxhq/shared/changes/shared";
import { trustIn } from "@maxhq/shared/changes/trust";
import { linkForDevice } from "@maxhq/shared/view/select";

import { useServices, useView } from "../../services";
import { useLetsNow, useLetsPhone } from "../phone/everything";
import { trustStorage } from "./kept";
import { trustWhile } from "./read";

/** The device the agent runs on, or null while the view doesn't know. */
export const useAgentDevice = (agent: AgentId): DeviceId | null =>
	useView((s) => {
		const workspace = s.view.tables.agent.get(agent)?.workspace;
		return (workspace && s.view.tables.workspace.get(workspace)?.device) || null;
	});

/** The agent's changes. They aren't read until something asks. */
export const useAgentChanges = (agent: AgentId): ChangesReader => {
	const { source, view } = useServices();
	const lets = useLetsNow();
	const key = useMemo(() => {
		const tables = () => view.getState().view.tables;
		const workspace = () => tables().agent.get(agent)?.workspace;
		return {
			agent,
			trust: trustWhile(trustIn(trustStorage, workspace), () => {
				const id = workspace();
				const device = id && tables().workspace.get(id)?.device;
				return device !== undefined && lets(device);
			}),
		};
	}, [agent, lets, view]);
	return useChanges(source, key);
};

/**
 * Reads the changes as the screen opens, unless `known` keeps a list that's
 * here already, such as for one file opened from it. Then reads them each time the agent's turn ends
 * while it's open, when the device comes or goes, and when it starts or
 * stops taking this phone's yes to a repository's settings.
 */
export const useReadsChanges = (agent: AgentId, reader: ChangesReader, known = false): void => {
	const { view } = useServices();
	const device = useAgentDevice(agent);
	const lets = useLetsPhone(device);
	const connected = useView(
		(s) => device !== null && linkForDevice(s.view, device)?.state.state === "connected"
	);
	useEffect(() => {
		if (!known || reader.store.getState().shown === null) reader.refresh();
	}, [reader, connected, known, lets]);
	useEffect(() => watchTurnEnds(view, agent, reader.refresh), [agent, reader, view]);
};
