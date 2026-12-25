// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One dialog with a task's runs and the requests it took, on two tabs. Each
// run names the agent it reached, which opens it and closes the settings. A
// timed task takes no requests, so it opens on its runs.

import { useI18n } from "@maxhq/shared/i18n";

import { Tabs } from "@base-ui/react/tabs";
import { RefreshCw } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Dialog, DialogHeader } from "@/components/ui/dialog";
import { openAgent } from "@/app/open-agent";
import { useServices, useView } from "@/app/services";
import { cn } from "@/lib/utils";
import { closeSettings } from "@/settings/store";
import type { Run, Task, TaskDelivery } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { formatWhen } from "@maxhq/shared/status/format";
import { takesRequests } from "@maxhq/shared/tasks/draft";
import {
	deliveryFacts,
	deliveryLabel,
	deliveryTone,
	RUN_OUTCOME,
	runLine,
	runNote,
	runTone,
	type Tone,
} from "@maxhq/shared/tasks/format";

import { useDeliveries, useRefreshActivity, useRuns } from "./queries";

export const TONE: Record<Tone, string> = {
	good: "bg-status-ready/15 text-status-ready-text",
	warn: "bg-status-busy/15 text-status-busy-text",
	bad: "bg-status-error/15 text-status-error-text",
	info: "bg-primary/15 text-primary",
	plain: "bg-secondary text-muted-foreground",
};

/** A short word with a tone behind it. */
export const Badge = ({
	tone,
	children,
	className,
	title,
}: {
	tone: Tone;
	children: string;
	className?: string;
	title?: string;
}) => {
	useI18n();
	return (
		<span
			title={title}
			className={cn(
				"inline-flex h-[20px] shrink-0 items-center rounded-[5px] px-1.5 text-[11px] font-[600]",
				TONE[tone],
				className
			)}
		>
			{children}
		</span>
	);
};

const Empty = ({ children }: { children: string }) => {
	useI18n();
	return <p className="px-1 py-6 text-center text-[12.5px] text-muted-foreground">{children}</p>;
};

const RunRow = ({ run, onLeave }: { run: Run; onLeave: () => void }) => {
	const { t } = useI18n();

	const services = useServices();
	const now = useNow(60_000);
	const agent = useView((s) => (run.agent ? s.view.tables.agent.get(run.agent) : undefined));
	const note = runNote(run);
	return (
		<li className="flex items-center gap-3 border-t border-sidebar-border py-2.5 first:border-t-0">
			<Badge tone={runTone(run.outcome)}>{RUN_OUTCOME[run.outcome]}</Badge>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="text-[12.5px] text-foreground">{runLine(run, now)}</span>
				{note ? (
					<span
						className={cn(
							"selectable text-xs",
							note.error ? "text-status-error-text" : "text-muted-foreground"
						)}
					>
						{note.text}
					</span>
				) : null}
			</div>
			{run.agent ? (
				agent ? (
					<Button
						onClick={() => {
							onLeave();
							closeSettings(services);
							openAgent(services, agent.id);
						}}
					>
						{agent.title}
					</Button>
				) : (
					<span className="text-xs text-muted-foreground">{t("Agent gone")}</span>
				)
			) : null}
		</li>
	);
};

const DeliveryRow = ({ delivery }: { delivery: TaskDelivery }) => {
	const { t } = useI18n();

	const now = useNow(60_000);
	const facts = deliveryFacts(delivery);
	return (
		<li className="flex items-center gap-3 border-t border-sidebar-border py-2.5 first:border-t-0">
			<Badge tone={deliveryTone(delivery.outcome)}>{deliveryLabel(delivery.outcome)}</Badge>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="text-[12.5px] text-foreground">
					{formatWhen(delivery.received, now)}
					<span className="text-muted-foreground">
						, <span className="selectable">{facts.join(", ")}</span>
					</span>
				</span>
				{delivery.missing_fields.length > 0 ? (
					<span className="selectable text-xs text-muted-foreground">
						{t("Missing {{value2}}", { value2: delivery.missing_fields.join(", ") })}
					</span>
				) : null}
				{delivery.refused_fields?.length ? (
					<span className="selectable text-xs text-muted-foreground">
						{t("Left out free text {{value2}}", {
							value2: delivery.refused_fields.join(", "),
						})}
					</span>
				) : null}
				{delivery.error ? (
					<span className="selectable text-xs text-status-error-text">
						{delivery.error}
					</span>
				) : null}
			</div>
		</li>
	);
};

const Runs = ({ task, onLeave }: { task: Task; onLeave: () => void }) => {
	const { t } = useI18n();

	const runs = useRuns(task.id);
	const listed = runs.data?.status === "ok" ? runs.data.data : null;
	if (!listed)
		return (
			<Empty>
				{runs.data || runs.error ? t("Couldn't read the runs") : t("Reading the runs")}
			</Empty>
		);
	if (listed.length === 0) return <Empty>{t("No runs yet")}</Empty>;
	return (
		<ul aria-label={t("Runs")}>
			{listed.map((run) => (
				<RunRow key={`${run.started}:${run.cause}`} run={run} onLeave={onLeave} />
			))}
		</ul>
	);
};

const Deliveries = ({ task }: { task: Task }) => {
	const { t } = useI18n();

	const deliveries = useDeliveries(task.id);
	const listed = deliveries.data?.status === "ok" ? deliveries.data.data : null;
	if (!listed)
		return (
			<Empty>
				{deliveries.data || deliveries.error
					? t("Couldn't read the requests")
					: t("Reading the requests")}
			</Empty>
		);
	if (listed.length === 0) return <Empty>{t("No requests yet")}</Empty>;
	return (
		<ul aria-label={t("Requests")}>
			{listed.map((d) => (
				<DeliveryRow key={d.id} delivery={d} />
			))}
		</ul>
	);
};

const TAB =
	"h-[28px] rounded-[6px] px-2.5 text-[12.5px] text-secondary-foreground hover:bg-secondary data-active:bg-selected data-active:text-foreground";

/** The Deliveries and runs dialog, open while `task` isn't null. */
export const TaskActivity = ({ task, onClose }: { task: Task | null; onClose: () => void }) => {
	const { t } = useI18n();

	const refresh = useRefreshActivity();
	const requests = task ? takesRequests(task.trigger.type) : false;
	return (
		<Dialog
			size="lg"
			open={task !== null}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
			className="flex flex-col overflow-hidden"
		>
			{task ? (
				<Tabs.Root
					defaultValue={requests ? "requests" : "runs"}
					className="flex min-h-0 flex-col gap-3"
				>
					<DialogHeader
						closes
						title={task.name}
						end={
							<IconButton
								icon={RefreshCw}
								label={t("Refresh")}
								size="lg"
								className="-my-1"
								onClick={() => void refresh(task.id)}
							/>
						}
					/>
					<Tabs.List className="flex gap-1">
						<Tabs.Tab value="requests" className={TAB}>
							{t("Deliveries")}
						</Tabs.Tab>
						<Tabs.Tab value="runs" className={TAB}>
							{t("Runs")}
						</Tabs.Tab>
					</Tabs.List>
					<div className="min-h-0 overflow-y-auto">
						<Tabs.Panel value="requests">
							<Deliveries task={task} />
						</Tabs.Panel>
						<Tabs.Panel value="runs">
							<Runs task={task} onLeave={onClose} />
						</Tabs.Panel>
					</div>
				</Tabs.Root>
			) : null}
		</Dialog>
	);
};
