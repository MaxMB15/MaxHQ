// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// "Who can reach this agent": the same access as the Agent access sheet,
// seen from the target. It lists the agent that started it, each Control
// pill's grant and the grants that pick it, its project or its whole
// device, each with what its button does, and lets another agent reach it.

import { useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";

import { useState } from "react";

import { useServices, useSteadyView } from "@/app/services";
import { Picker } from "@/new-agent/picker";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogClose,
	DialogFooter,
	DialogHeader,
} from "@/components/ui/dialog";
import { Label } from "@/settings/controls";
import type { AccessLevel, Agent } from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import { controlFailure, takeBackGrant } from "@maxhq/shared/agent-access/control";
import {
	grantWithPick,
	pickNote,
	type Reacher,
	reacherLine,
	reachCandidates,
	reachersOf,
	withoutAgent,
} from "@maxhq/shared/agent-access/grant";

import {
	type AccessHolder,
	AccessSheet,
	agentHolder,
	grantHolder,
	LevelChoice,
} from "./access-sheet";
import { useAgentDefaults, useKeys, usePermissionList, useRefreshAgentTools } from "./queries";
import { ReachRow } from "./reach-row";

/** The agents, keys and tasks that reach `agent`, for its menu's count. */
export const useReachers = (agent: Agent): Reacher[] => {
	const view = useSteadyView();
	const permissions = usePermissionList();
	const now = useNow(60_000);
	return reachersOf(view, permissions, agent, now);
};

const Body = ({ agent }: { agent: Agent }) => {
	const { t } = useI18n();

	const { source } = useServices();
	const view = useSteadyView();
	const permissions = usePermissionList();
	const defaults = useAgentDefaults().data;
	const keys = useKeys().data;
	const refresh = useRefreshAgentTools();
	const now = useNow(60_000);
	const rows = reachersOf(view, permissions, agent, now, keys?.status === "ok" ? keys.data : []);
	const candidates = reachCandidates(view, permissions, rows, agent);
	const [chosen, setChosen] = useState<string | null>(null);
	const [level, setLevel] = useState<AccessLevel>("read");
	const [narrowing, setNarrowing] = useState<AccessHolder | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const holder = candidates.find((each) => each.id === chosen) ?? candidates[0];

	const act = async (what: string, action: () => Promise<ActionResult>) => {
		setBusy(true);
		setError(null);
		try {
			const failure = controlFailure(await action());
			await refresh();
			if (failure) setError(failure);
		} catch (e) {
			console.warn(`Couldn't ${what}`, e);
			setError(t("Couldn't {{what}}. Try again.", { what }));
		} finally {
			setBusy(false);
		}
	};

	const narrow = (row: Reacher) => {
		if (!row.permission) return;
		const found =
			row.holder.kind === "agent" ? view.tables.agent.get(row.holder.agent) : undefined;
		setNarrowing(
			found
				? agentHolder(view, found)
				: grantHolder(view, row.permission, keys?.status === "ok" ? keys.data : [])
		);
	};

	const takeBack = (row: Reacher) => {
		const control = row.control;
		if (control) void act(t("take back control"), () => takeBackGrant(source, view, control));
	};

	const button = (row: Reacher) => {
		switch (row.action) {
			case "remove": {
				const permission = row.permission;
				return permission ? (
					<Button
						disabled={busy}
						onClick={() =>
							void act(t("save it"), () =>
								source.grantPermission(withoutAgent(permission, agent.id))
							)
						}
					>
						{t("Remove")}
					</Button>
				) : null;
			}
			case "narrow":
				return row.permission ? (
					<Button onClick={() => narrow(row)}>{t("Narrow")}</Button>
				) : null;
			case "take_back":
				return (
					<Button disabled={busy} onClick={() => takeBack(row)}>
						{t("Take back")}
					</Button>
				);
			case null:
				return null;
		}
	};

	const allow = () => {
		if (!holder || !defaults) return;
		const made = grantWithPick(view, permissions, holder, agent, level, {
			id: crypto.randomUUID(),
			defaults,
			now,
		});
		if (made === null) {
			setError(t("Its workspace is gone, so it can't hold a permission."));
			return;
		}
		void act(t("save it"), () => source.grantPermission(made));
	};

	return (
		<>
			{rows.length === 0 ? (
				<p className="text-[12.5px] text-muted-foreground">
					{t("Only you can reach it now.")}
				</p>
			) : (
				<ul aria-label={t("Who can reach this agent")} className="flex flex-col gap-1.5">
					{rows.map((row) => (
						<ReachRow key={row.key} title={row.name} detail={reacherLine(row)}>
							{button(row)}
						</ReachRow>
					))}
				</ul>
			)}
			{holder ? (
				<section
					aria-label={t("Let another agent reach it")}
					className="flex flex-col gap-2"
				>
					<Label>{t("Let another agent reach it")}</Label>
					<div className="flex flex-wrap items-center gap-2">
						<Picker
							label={t("Agent")}
							value={holder.id}
							options={candidates.map((each) => ({
								value: each.id,
								label: each.title,
							}))}
							onChange={setChosen}
						/>
						<LevelChoice name={holder.title} level={level} onChange={setLevel} />
						<Button tone="primary" disabled={busy || !defaults} onClick={allow}>
							{t("Allow")}
						</Button>
					</div>
					<p className="text-[11.5px] text-muted-foreground">
						{pickNote(permissions, holder, agent)}
					</p>
				</section>
			) : null}
			{error ? (
				<p role="alert" className="text-[11.5px] text-status-error-text">
					{error}
				</p>
			) : null}
			<DialogFooter>
				<DialogClose>{t("Done")}</DialogClose>
			</DialogFooter>
			{narrowing ? (
				<AccessSheet
					holder={narrowing}
					open
					onOpenChange={(open) => {
						if (!open) setNarrowing(null);
					}}
				/>
			) : null}
		</>
	);
};

/** "Who can reach this agent" for `agent`, open while `open` is. */
export const ReachersSheet = ({
	agent,
	open,
	onOpenChange,
}: {
	agent: Agent;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) => {
	const { t } = useI18n();

	const title = t("Who can reach {{name}}", { name: agent.title || t("This agent") });
	return (
		<Dialog open={open} onOpenChange={onOpenChange} aria-label={title}>
			<DialogBody>
				<DialogHeader
					title={title}
					description={t("The agents, keys and tasks that reach it, besides you.")}
				/>
				<Body agent={agent} />
			</DialogBody>
		</Dialog>
	);
};
