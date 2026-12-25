// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The pages that set what an agent runs with: its permission mode and its
// model on sheet pages, and its effort level on a slider in a small dialog.
// The More sheet opens them, and so do the composer's `/permissions`,
// `/model` and `/effort`, so both change the agent the same way and say
// why in a banner when a change fails. A model or level picked while a turn
// runs waits for its end, and the pill over the composer opens its page.

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useState } from "react";

import { askRestart } from "@maxhq/shared/agent-limits/actions";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import { pickEffort, pickModel } from "@maxhq/shared/agent-view/switching";
import type { Agent, SwitchAsk } from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import { AUTO_QUESTION } from "@maxhq/shared/settings/auto-mode";
import type { ViewState } from "@maxhq/shared/view/replica";

import type { Screens } from "../../navigation";
import { useServices } from "../../services";
import { confirm, type SheetPage, showSheet } from "../../ui/choose";
import { notifyError } from "../../ui/notice";
import { useLetsEach } from "../phone/everything";
import { autoConsent } from "./auto-consent";
import { EffortDialog } from "./EffortDialog";
import { effortPick, modelSheet, permissionSheet, pickPermission, runControl } from "./more";

/** A control the composer opens on its own, as a sheet or the effort dialog. */
export type ControlPage = "permission" | "model" | "effort";

/** The control pages for `agent`, and the effort dialog to draw. */
export const useControlPages = (agent: Agent) => {
	const services = useServices();
	const { source } = services;
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const lets = useLetsEach();
	const [effortOpen, setEffortOpen] = useState(false);

	const run = (what: string, action: () => Promise<ActionResult>) =>
		void runControl(what, action).then((why) => {
			if (why) notifyError(why);
		});
	const askAuto = (yes: () => void) => confirm(AUTO_QUESTION, AUTO_QUESTION.action, yes);

	/** The permission page for the agent as `view` has it, or null while it has no mode. */
	const permissionPage = (view: ViewState, now: Agent): SheetPage | null => {
		const permission = now.permission;
		if (!permission) return null;
		const device = agentDevice(view, now);
		return permissionSheet(
			view,
			now,
			permission,
			pickPermission(autoConsent, askAuto, (mode) =>
				run("change the permission mode", () => source.setPermission(now.id, mode))
			),
			device !== null && lets(device)
		);
	};
	/** Makes the agent's queued switch now, or takes it back. */
	const switchNow = (ask: SwitchAsk) =>
		run("switch the agent", () => source.switchAgent(agent.id, ask));
	const modelPage = (view: ViewState, now: Agent): SheetPage => {
		const device = agentDevice(view, now);
		return modelSheet(
			view,
			now,
			(model, to) => run("change the model", () => pickModel(source, view, now, model, to)),
			switchNow,
			{
				lets: device !== null && lets(device),
				update: (row) =>
					run("update its CLI", () => source.updateTools(row.device, [row.target])),
				open: (at) => navigation.navigate("SettingsPage", { page: "clis", device: at }),
				restart: (ask) => run("restart its CLI", () => askRestart(source, now.id, ask)),
			}
		);
	};

	// The pages read the view as it is when you open them, so they list what's there now.
	const open = (page: ControlPage) => {
		if (page === "effort") return setEffortOpen(true);
		const view = services.view.getState().view;
		const now = view.tables.agent.get(agent.id) ?? agent;
		const shown = page === "model" ? modelPage(view, now) : permissionPage(view, now);
		if (shown) showSheet(shown);
	};

	const effortDialog = (
		<EffortDialog
			pick={effortOpen ? effortPick(services.view.getState().view, agent) : null}
			onPick={(level) => {
				const { view } = services.view.getState();
				const now = view.tables.agent.get(agent.id) ?? agent;
				run("change the effort level", () => pickEffort(source, view, now, level));
			}}
			close={() => setEffortOpen(false)}
		/>
	);

	return { run, permissionPage, modelPage, open, effortDialog, switchNow };
};
