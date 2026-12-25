// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One container workspace MaxHQ made: its dot and state, the guest and
// egress lines, its unsaved work, a bar while it's being made, Start, Stop
// and Delete, its snapshots, and a More menu that opens it in an editor.
// Stop asks when it cuts an agent off or leaves unsaved work inside. Delete
// always asks, and once more when the device refuses because of unpushed
// work, before it throws that work away.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";

import { OpenInMenu } from "@/agent-view/open-in";
import { useServices, useSteadyView } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { ConnectionDot } from "@/components/status/dots";
import { useAction } from "@maxhq/shared/lib/use-action";
import type { ActionResult } from "@maxhq/shared/data/source";
import { useNow } from "@maxhq/shared/lib/clock";
import { cn } from "@/lib/utils";
import { SECONDARY, StatusNote } from "@/settings/controls";
import { unsavedOf } from "@maxhq/shared/hosts/unsaved";
import { sentence } from "@maxhq/shared/status/format";
import { deviceName } from "@maxhq/shared/view/select";

import {
	bootLine,
	deleteRefusal,
	showsSnapshots,
	stopQuestion,
} from "@maxhq/shared/workspaces/device";
import {
	ACTION_LABEL,
	ACTION_NOTE,
	cloneLabel,
	cloneOf,
	egressText,
	guestText,
	isLive,
	type MadeWorkspace,
	STATE_TONE,
	stateLook,
	stateText,
	type WorkspaceAction,
	workspaceActions,
} from "@maxhq/shared/workspaces/state";

import { WorkspaceSnapshots } from "./workspace-snapshots";

/** A workspace MaxHQ made, with what you can do to it. */
export const WorkspaceCard = ({
	workspace,
	showProject = true,
	showDevice = false,
}: {
	workspace: MadeWorkspace;
	/** Names the project, for lists that hold more than one. */
	showProject?: boolean;
	/** Names the device, for lists that span devices. */
	showDevice?: boolean;
}) => {
	const { t } = useI18n();

	const services = useServices();
	const { source } = services;
	const view = useSteadyView();
	const now = useNow(5000);
	const { busy, note, setNote, run: send } = useAction();
	const [showSnapshots, setShowSnapshots] = useState(false);

	const { managed, location } = workspace;
	const look = stateLook(managed.state);
	const state = cloneLabel(cloneOf(workspace)) ?? stateText(managed.state);
	const live = isLive(view, workspace.device, now);
	const where = deviceName(view, workspace.device);
	const project = workspace.project
		? (view.tables.project.get(workspace.project)?.name ?? workspace.project)
		: null;
	const actions = live ? workspaceActions(managed.state) : [];
	const unsaved = unsavedOf(workspace, now);
	const snapshots = showsSnapshots(view, workspace, actions);

	const run = (action: WorkspaceAction, call: () => Promise<ActionResult>) =>
		send(ACTION_NOTE[action], call, {
			failed: t("Couldn't reach the device. Try again."),
			say: sentence,
		});

	const stop = async () => {
		const question = stopQuestion(view, workspace, now);
		if (question && !(await requestConfirm(services, question))) return;
		await run("stop", () => source.stopWorkspace(workspace.id));
	};

	const remove = async (discard: boolean) => {
		const seen: { refused: string | null } = { refused: null };
		await run("delete", async () => {
			const result = await source.deleteWorkspace(workspace.id, discard);
			seen.refused = deleteRefusal(result);
			return result;
		});
		if (seen.refused === null) return;
		setNote(null);
		const discards = await requestConfirm(services, {
			title: `${sentence(seen.refused)}.`,
			detail: t("Push it first to keep it. Deleting now throws that work away for good."),
			action: t("Discard and delete"),
		});
		if (discards) await remove(true);
	};

	const askRemove = async () => {
		const sure = await requestConfirm(services, {
			title: t("Delete {{instance}}", { instance: location.instance }),
			detail: t("The container and everything in it go, and so do its agents."),
			action: t("Delete"),
		});
		if (sure) await remove(false);
	};

	const press = (action: WorkspaceAction) => {
		switch (action) {
			case "start":
				return void run("start", () => source.startWorkspace(workspace.id));
			case "stop":
				return void stop();
			case "delete":
				return void askRemove();
		}
	};

	const meta = [
		showProject ? project : null,
		showDevice ? t("on {{where}}", { where: where }) : null,
	]
		.filter(Boolean)
		.join(" ");

	return (
		<div
			role="group"
			data-instance={location.instance}
			aria-label={t("Workspace {{instance}}", { instance: location.instance })}
			className="flex flex-col gap-2 border-t border-sidebar-border px-4 py-3 first:border-t-0"
		>
			<div className="flex items-center gap-2.5">
				<ConnectionDot look={look} size={8} label={state} />
				<span
					title={location.instance}
					className="selectable min-w-0 truncate font-mono text-[12.5px] text-foreground-strong"
				>
					{location.instance}
				</span>
				{meta ? (
					<span
						title={meta}
						className="selectable min-w-0 truncate text-[11.5px] text-muted-foreground"
					>
						{meta}
					</span>
				) : null}
				<span className="flex-1" />
				<StatusNote note={note} />
				{actions.map((action) => (
					<button
						key={action}
						type="button"
						className={SECONDARY}
						disabled={busy}
						onClick={() => press(action)}
					>
						{ACTION_LABEL[action]}
					</button>
				))}
				{snapshots ? (
					<button
						type="button"
						className={SECONDARY}
						aria-expanded={showSnapshots}
						onClick={() => setShowSnapshots((on) => !on)}
					>
						{t("Snapshots")}
					</button>
				) : null}
				<OpenInMenu
					workspace={workspace.id}
					name={location.instance}
					onFail={(text) => setNote({ text, error: true })}
				/>
			</div>

			<p className={cn("pl-[18px] text-xs", STATE_TONE[look])}>{state}</p>

			{managed.state.state === "creating" ? (
				<div
					role="progressbar"
					aria-label={t("Making {{instance}}", { instance: location.instance })}
					aria-valuemin={0}
					aria-valuemax={managed.state.of}
					aria-valuenow={managed.state.done}
					className="ml-[18px] h-1 overflow-hidden rounded-full bg-track"
				>
					<div
						className="h-full rounded-full bg-status-connecting transition-[width] duration-300"
						style={{
							width: `${(managed.state.done / Math.max(1, managed.state.of)) * 100}%`,
						}}
					/>
				</div>
			) : null}

			<ul className="flex flex-col gap-0.5 pl-[18px] text-xs text-muted-foreground">
				{managed.state.state === "creating" ? null : (
					<li className="selectable">{guestText(managed.guest, now)}</li>
				)}
				<li
					className={cn(
						"selectable",
						managed.egress.state === "failed" && "text-status-error-text"
					)}
				>
					{egressText(managed.egress, now)}
				</li>
				<li className="selectable">{bootLine(workspace, where)}</li>
				{unsaved ? (
					<li className={cn(unsaved.any && !unsaved.old && "text-secondary-foreground")}>
						{`${unsaved.text}. ${unsaved.readAt}.`}
					</li>
				) : null}
				<li className="selectable font-mono text-[11.5px]">{location.path}</li>
			</ul>

			{snapshots && showSnapshots ? (
				<WorkspaceSnapshots
					workspace={workspace}
					instance={location.instance}
					live={live}
					now={now}
				/>
			) : null}

			{!live && workspaceActions(managed.state).length > 0 ? (
				<p className="pl-[18px] text-xs text-muted-foreground">
					{t("Connect to {{where}} to start, stop or delete it.", { where: where })}
				</p>
			) : null}
		</div>
	);
};
