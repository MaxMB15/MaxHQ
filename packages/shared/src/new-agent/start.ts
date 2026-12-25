// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the New agent form does on the Mac and on the phone, apart from
// drawing it: it reads each candidate's load every 5 seconds, it says where
// the mode came from until you pick one, and it starts the agent. Starting
// checks an Auto you didn't pick first, then sends the spec, asks about the
// programs a worktree's repository would have git run, and says why in
// words when the agent didn't start.

import { useEffect, useState } from "react";

import { t } from "../i18n";
import type { AgentId, AgentSpec, DeviceId, PermissionMode } from "../bindings";
import type { KeptTrust } from "../changes/reader";
import type { ActionResult, DataSource, DeviceLoad } from "../data/source";
import type { AgreedMode } from "../settings/auto-mode";
import { deviceDefault, MODE_LABEL } from "../settings/permission";
import { accountName } from "../status/usage";
import type { ViewState } from "../view/replica";
import { deviceName } from "../view/select";

import { type Choices, type Resolved, startFailure } from "./spec";

/** How often the form reads the candidates' load. */
export const LOAD_POLL_MS = 5000;

/** The latest load of each device in `devices`, read again every 5 seconds. */
export const useLoads = (
	source: Pick<DataSource, "readLoad">,
	devices: readonly DeviceId[]
): DeviceLoad[] => {
	const [loads, setLoads] = useState<DeviceLoad[]>([]);
	const key = devices.join(",");
	useEffect(() => {
		if (key === "") return;
		const asked = key.split(",");
		let live = true;
		const read = () =>
			source.readLoad(asked).then(
				(next) => {
					if (live) setLoads(next);
				},
				(error: unknown) => console.warn(t("Couldn't read the devices' load"), error)
			);
		void read();
		const timer = setInterval(() => void read(), LOAD_POLL_MS);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, [source, key]);
	return loads;
};

/**
 * Where the mode came from, until you pick one: your last pick there, given
 * as `last`, or the device's default, or what the agent runs in instead when
 * it has no such mode. Null once you pick one or before there's a device.
 */
export const modeNote = (
	view: ViewState,
	choices: Choices,
	r: Resolved,
	last: PermissionMode | null = null
): string | null => {
	if (choices.mode !== null || !r.device) return null;
	const mode = MODE_LABEL[r.mode];
	if (r.mode === last) return t("{{mode}}, as you picked here last time.", { mode });
	const wanted = deviceDefault(view, r.device);
	if (r.mode === wanted)
		return t("{{value1}} is the default on {{deviceName}}.", {
			value1: mode,
			deviceName: deviceName(view, r.device),
		});
	if (!r.account) return null;
	if (r.account.vendor === "codex") return t("Codex has no plan mode, so it asks first.");
	return t("{{agent}} has no {{wanted}} mode, so it starts in {{mode}}.", {
		agent: accountName(r.account),
		wanted: MODE_LABEL[wanted],
		mode,
	});
};

/** How starting went: the agent that started, or why not, null for a question you closed. */
export type StartOutcome = { readonly agent: AgentId } | { readonly failure: string | null };

/** The steps a start takes, which each app fills in. */
export type StartSteps = {
	/** The Auto check, with the mode it settles on. */
	readonly agree: (mode: PermissionMode) => Promise<AgreedMode>;
	/** Anything to send before the agent, such as the project's first settings. */
	readonly before?: (spec: AgentSpec) => Promise<void>;
	/** Sends the spec. */
	readonly start: (spec: AgentSpec) => Promise<ActionResult>;
	/** What a start in a worktree needs. Without it, one that has to ask doesn't start. */
	readonly trust?: WorktreeTrust;
};

/**
 * How a start in a worktree asks about the programs the repository's own
 * git settings name, and where your yes to those exact settings is kept.
 */
export type WorktreeTrust = {
	readonly kept: KeptTrust;
	/** Shows the settings, and says whether to go on. */
	readonly ask: (settings: readonly string[]) => Promise<boolean>;
};

const trusting = (spec: AgentSpec, trusted: string | null): AgentSpec =>
	spec.worktree ? { ...spec, worktree: { ...spec.worktree, trusted } } : spec;

/**
 * Starts the agent `spec` describes, in `mode` when the spec names none.
 * An Auto you didn't pick asks first, and Ask first instead starts it in
 * Ask first. Nothing here throws: what went wrong comes back in words.
 */
export const startNewAgent = async (
	spec: AgentSpec,
	mode: PermissionMode,
	steps: StartSteps
): Promise<StartOutcome> => {
	try {
		const asked = spec.permission ?? mode;
		const agreed = await steps.agree(asked);
		if (agreed.mode === null) return { failure: agreed.failure };
		if (agreed.failure) console.warn(agreed.failure);
		const sent = agreed.mode === asked ? spec : { ...spec, permission: agreed.mode };
		await steps.before?.(sent);
		const { trust } = steps;
		let asking = trusting(sent, trust?.kept.read() ?? null);
		// Settings that change while you read them are asked about again.
		for (;;) {
			const result = await steps.start(asking);
			const data = result.status === "ok" ? result.data : null;
			if (data?.status === "started") return { agent: data.agent };
			if (data?.status !== "worktree_needs_trust" || !trust)
				return { failure: startFailure(result) };
			if (!(await trust.ask(data.settings))) return { failure: null };
			trust.kept.write(data.token);
			asking = trusting(asking, data.token);
		}
	} catch (error) {
		console.warn(t("Couldn't start the agent"), error);
		return { failure: t("It didn't start. Try again.") };
	}
};
