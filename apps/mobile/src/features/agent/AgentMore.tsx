// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The More button in an agent's header. Its sheet (`morePage`) opens find
// over the feed and the list of your prompts, renames the agent in a small
// dialog, picks its permission mode and model on pages that slide into the
// same sheet and its effort level on a slider in a small dialog, as the
// desktop's composer does, links a pull request to it in a sheet, opens its
// details, its sub-agents and its ports and processes, copies its session
// ID and exports the conversation from a page of its own, opens its agent
// access and the Move screen, and stops it or deletes one MaxHQ holds after
// asking on a confirm card. The screen goes back to the agents once it's
// gone. A copy says so in a toast, and a control that fails says why in a
// banner.

import { t, useI18n } from "@maxhq/shared/i18n";

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";

import { STOP_AGENT } from "@maxhq/shared/agent-view/controls";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type { Agent, Permission } from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import { AUTO_QUESTION } from "@maxhq/shared/settings/auto-mode";
import { deleteAgents, deleteQuestion } from "@maxhq/shared/ui/delete-agents";
import type { ViewState } from "@maxhq/shared/view/replica";

import type { Screens } from "../../navigation";
import { useLetsEach } from "../phone/everything";
import { LinkPullSheet } from "../pulls";
import { useServices } from "../../services";
import { confirm, showSheet } from "../../ui/choose";
import { IconButton } from "../../ui/Header";
import { More } from "../../ui/Icon";
import { notify, notifyError } from "../../ui/notice";
import { autoConsent } from "./auto-consent";
import type { ExportTo } from "./ExportConversation";
import {
	type CopyOut,
	copyOutSheet,
	createRenameDialog,
	type MoreChoice,
	type MorePick,
	effortPick,
	modelSheet,
	morePage,
	permissionSheet,
	pickPermission,
	runControl,
	stopQuestion,
} from "./more";
import { EffortDialog } from "./EffortDialog";
import { type PermissionSource, permissions, revokeHeld, revokeQuestion } from "./permissions";
import { RenameDialog } from "./RenameDialog";
import { renamesOf, useShownTitle } from "./renames";

/** Asks first, then revokes `held` and says why when it didn't. */
export const askRevoke = (source: PermissionSource, view: ViewState, held: Permission): void =>
	confirm(
		revokeQuestion(view, held, Date.now()),
		t("Revoke"),
		() =>
			void revokeHeld(permissions, source, held).then((why) => {
				if (why) notifyError(why);
			})
	);

export const AgentMore = ({
	agent,
	onFind,
	onPrompts,
	onExport,
	onDeleted,
}: {
	agent: Agent;
	onFind: () => void;
	/** Opens the list of your prompts. */
	onPrompts: () => void;
	onExport: (to: ExportTo) => void;
	onDeleted: () => void;
}) => {
	const { t } = useI18n();

	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const services = useServices();
	const { source } = services;
	const [dialog] = useState(() => createRenameDialog(renamesOf(services)));
	const [effortOpen, setEffortOpen] = useState(false);
	const [linking, setLinking] = useState(false);
	const title = useShownTitle(agent);
	const lets = useLetsEach();

	const run = (what: string, action: () => Promise<ActionResult>) =>
		void runControl(what, action).then((why) => {
			if (why) notifyError(why);
		});
	const remove = async () => {
		const { deleted, failures } = await deleteAgents(source, [agent]);
		if (deleted.has(agent.id)) onDeleted();
		else if (failures.length > 0) notifyError(failures.join(" "));
	};
	const confirmDelete = () =>
		confirm({ ...deleteQuestion([agent]), icon: "delete" }, t("Delete"), () => void remove());
	const confirmStop = () =>
		confirm(stopQuestion(title), STOP_AGENT.label, () =>
			run("stop the agent", () => source.stopAgent(agent.id))
		);
	const askAuto = (yes: () => void) => confirm(AUTO_QUESTION, AUTO_QUESTION.action, yes);
	const copyOut = (now: Agent) =>
		copyOutSheet(now, (what: CopyOut) => {
			if (what !== "session") return onExport(what);
			const id = now.vendor_session_id;
			if (id)
				void Clipboard.setStringAsync(id).then(
					() => notify(t("Copied"), { detail: id }),
					() => notifyError(t("Couldn't copy"))
				);
		});
	// The pages read the view as it is when you tap, so they list what's there now.
	const open = () => {
		const view = services.view.getState().view;
		const now = view.tables.agent.get(agent.id) ?? agent;
		const device = agentDevice(view, now);
		const permission = now.permission;
		const go = (pick: () => void): MorePick => ({ pick });
		const picks: Record<MoreChoice, MorePick> = {
			find: go(onFind),
			prompts: go(onPrompts),
			rename: go(() => dialog.open(now)),
			// The page offers Permission only for an agent that has a mode.
			permission: permission
				? {
						page: () =>
							permissionSheet(
								view,
								now,
								permission,
								pickPermission(autoConsent, askAuto, (mode) =>
									run("change the permission mode", () =>
										source.setPermission(now.id, mode)
									)
								),
								device !== null && lets(device)
							),
					}
				: go(() => {}),
			model: {
				page: () =>
					modelSheet(view, now, (model, to) =>
						run("change the model", () => source.setModel(now.id, model, to))
					),
			},
			effort: go(() => setEffortOpen(true)),
			link: go(() => setLinking(true)),
			details: go(() => navigation.navigate("AgentInfo", { agent: now.id })),
			subAgents: go(() => navigation.navigate("SubAgents", { agent: now.id })),
			running: go(() => navigation.navigate("Running", { agent: now.id })),
			usage: go(() => navigation.navigate("AgentLimits", { agent: now.id })),
			copyOut: { page: () => copyOut(now) },
			access: go(() => navigation.navigate("AgentAccess", { agent: now.id })),
			move: go(() => navigation.navigate("MoveAgent", { agent: now.id })),
			stop: go(confirmStop),
			delete: go(confirmDelete),
		};
		showSheet(morePage(view, now, title, picks, Date.now()));
	};

	return (
		<>
			<IconButton label={t("More")} onPress={open}>
				<More />
			</IconButton>
			<RenameDialog dialog={dialog} />
			<LinkPullSheet agent={agent} open={linking} onClose={() => setLinking(false)} />
			<EffortDialog
				pick={effortOpen ? effortPick(services.view.getState().view, agent) : null}
				onPick={(level) =>
					run("change the effort level", () => source.setEffort(agent.id, level))
				}
				close={() => setEffortOpen(false)}
			/>
		</>
	);
};
