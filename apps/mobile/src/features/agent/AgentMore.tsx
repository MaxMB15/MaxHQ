// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The More button in an agent's header. Its sheet (`morePage`) opens find
// over the feed and the list of your prompts, renames the agent in a small
// dialog, picks its permission mode and model on pages that slide into the
// same sheet and its effort level on a slider in a small dialog, as the
// desktop's composer does (control-pages.tsx, which the phone's composer
// opens too), links a pull request to it in a sheet, opens its
// details, what changed in its checkout, its sub-agents and its ports and
// processes, copies its session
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
import type { Agent, Permission } from "@maxhq/shared/bindings";
import { changedCount } from "@maxhq/shared/changes/look";
import { deleteAgents, deleteQuestion } from "@maxhq/shared/ui/delete-agents";
import type { ViewState } from "@maxhq/shared/view/replica";

import type { Screens } from "../../navigation";
import { readAgain, useAgentChanges } from "../changes";
import { LinkPullSheet } from "../pulls";
import { agentForge } from "../pulls/pulls";
import { useServices, useView } from "../../services";
import { confirm, showSheet } from "../../ui/choose";
import { IconButton } from "../../ui/Header";
import { More } from "../../ui/Icon";
import { notify, notifyError } from "../../ui/notice";
import { useControlPages } from "./control-pages";
import type { ExportTo } from "./ExportConversation";
import {
	type CopyOut,
	copyOutSheet,
	createRenameDialog,
	type MoreChoice,
	type MorePick,
	morePage,
	stopQuestion,
} from "./more";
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
	const [linking, setLinking] = useState(false);
	const forge = useView((s) => agentForge(s.view, agent));
	const title = useShownTitle(agent);
	const controls = useControlPages(agent);
	const { run } = controls;
	const changes = useAgentChanges(agent.id);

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
		const permissionPage = controls.permissionPage(view, now);
		const go = (pick: () => void): MorePick => ({ pick });
		const picks: Record<MoreChoice, MorePick> = {
			find: go(onFind),
			prompts: go(onPrompts),
			rename: go(() => dialog.open(now)),
			// The page offers Permission only for an agent that has a mode.
			permission: permissionPage ? { page: () => permissionPage } : go(() => {}),
			model: { page: () => controls.modelPage(view, now) },
			effort: go(() => controls.open("effort")),
			link: go(() => setLinking(true)),
			details: go(() => navigation.navigate("AgentInfo", { agent: now.id })),
			changes: go(() => navigation.navigate("Changes", { agent: now.id })),
			subAgents: go(() => navigation.navigate("SubAgents", { agent: now.id })),
			running: go(() => navigation.navigate("Running", { agent: now.id })),
			usage: go(() => navigation.navigate("AgentLimits", { agent: now.id })),
			copyOut: { page: () => copyOut(now) },
			access: go(() => navigation.navigate("AgentAccess", { agent: now.id })),
			move: go(() => navigation.navigate("MoveAgent", { agent: now.id })),
			stop: go(confirmStop),
			delete: go(confirmDelete),
		};
		const page = () =>
			morePage(view, now, title, picks, Date.now(), changedCount(changes.store.getState()));
		const renew = showSheet(page());
		// The count from the last read shows until this one is in.
		void readAgain(changes).then(() => renew(page()));
	};

	return (
		<>
			<IconButton label={t("More")} onPress={open}>
				<More />
			</IconButton>
			<RenameDialog dialog={dialog} />
			<LinkPullSheet
				agent={agent}
				forge={forge}
				open={linking}
				onClose={() => setLinking(false)}
			/>
			{controls.effortDialog}
		</>
	);
};
