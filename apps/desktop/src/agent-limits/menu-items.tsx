// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent's memory and CPU in its menus: what it uses now, split into its
// CLI and the tools it started, its busiest processes with Stop, then Full
// speed, Memory limit, Compact at, Keep loaded and Restart CLI now, in the
// sidebar's menu and the header's More menu alike. Only for an agent whose
// device keeps limits, which a lead agent MaxHQ holds on a new enough
// `maxd` is. Compact at shows for any Claude Code or Codex lead whose
// `maxd` has it, alone when the limits don't show.

import { Menu } from "@base-ui/react/menu";
import { Check, ChevronRight, Cpu, Gauge, MemoryStick, Pin, RotateCcw, Shrink } from "lucide-react";
import type { ReactNode } from "react";

import {
	canStopProcess,
	hasAgentLimits,
	processDetail,
	restartCli,
	restartCliFor,
} from "@maxhq/shared/agent-limits/actions";
import {
	fullSpeedDetail,
	keepLoadedDetail,
	memoryLimitFrom,
	memoryLimitOptions,
	memoryLimitValue,
} from "@maxhq/shared/agent-limits/settings";
import { memorySplit, processKey } from "@maxhq/shared/agent-limits/usage";
import type { Agent, AgentId, InboxChange, UsageProcess } from "@maxhq/shared/bindings";
import { restartDetail } from "@maxhq/shared/fleet/clis";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import {
	agentCompactsAt,
	agentDeviceCompactAt,
	COMPACT_AT_CUSTOM,
	compactAtFrom,
	compactAtLabel,
	compactAtOptions,
	compactAtValue,
	compactSoonerDetail,
	takesCompactAt,
} from "@maxhq/shared/settings/compact-at";
import { inboxOf } from "@maxhq/shared/view/inbox";

import { useServices, useView } from "@/app/services";
import { MENU_ITEM, MENU_POPUP } from "@/composer";
import { Tick } from "@/composer/pickers";
import { cn } from "@/lib/utils";
import { runSteps } from "@/sidebar/commands";

import { requestCompactAt } from "./custom-compact";
import { confirmAndStop } from "./stop";

const ICON = "shrink-0 text-secondary-foreground";
const LABEL = "text-[12.5px] font-[550]";
const DETAIL = "text-[11px] text-muted-foreground";
const SEPARATOR = "mx-1 my-[5px] h-px bg-border";

/** The processes the menu lists, busiest first as `maxd` sends them. */
export const MENU_PROCESSES = 4;

// The words beside an item's icon: its label and, when the menu has room,
// what it does.
const Words = ({ label, detail }: { label: string; detail: string | null }) => (
	<span className="flex min-w-0 flex-1 flex-col gap-px">
		<span className={cn(LABEL, "truncate")}>{label}</span>
		{detail ? <span className={DETAIL}>{detail}</span> : null}
	</span>
);

// What the agent uses now. It reads as a heading, not an item.
const UsageHeader = ({ agent }: { agent: Agent }) => {
	const usage = agent.usage;
	if (!usage) return null;
	return (
		<div className="flex flex-col gap-px px-2 pt-1 pb-1.5">
			<span className="flex items-baseline gap-2">
				<span className="font-mono text-[12px] font-[600] text-foreground tabular-nums">
					{processDetail({ cpu: usage.cpu, memory: usage.memory })}
				</span>
				{usage.growing ? (
					<span className="text-[11px] font-[600] text-status-busy-text">
						{translate("Growing")}
					</span>
				) : null}
			</span>
			<span className={DETAIL}>{memorySplit(usage)}</span>
		</div>
	);
};

// One of the busiest processes: Stop asks first, and the agent's own CLI
// has none.
const ProcessItem = ({
	agent,
	process,
	onFail,
}: {
	agent: Agent;
	process: UsageProcess;
	onFail: (text: string) => void;
}) => {
	const services = useServices();
	const words = (
		<span className="flex min-w-0 flex-1 flex-col gap-px">
			<span className="truncate font-mono text-[12px] text-foreground">{process.name}</span>
			<span className={cn(DETAIL, "tabular-nums")}>{processDetail(process)}</span>
		</span>
	);
	if (!canStopProcess(process))
		return (
			<div className="flex items-center gap-2.5 px-2 py-1.5 select-none">
				<Cpu aria-hidden size={13} strokeWidth={2} className={ICON} />
				{words}
				<span className="shrink-0 text-[11px] text-muted-foreground">
					{translate("CLI")}
				</span>
			</div>
		);
	return (
		<Menu.Item
			label={process.name}
			onClick={() => {
				void confirmAndStop(services, agent, process).then((why) => {
					if (why) onFail(why);
				});
			}}
			className={MENU_ITEM}
		>
			<Cpu aria-hidden size={13} strokeWidth={2} className={ICON} />
			{words}
			<span className="shrink-0 rounded-[5px] border border-input px-1.5 py-px text-[11px] font-[550] text-status-error-text">
				{translate("Stop")}
			</span>
		</Menu.Item>
	);
};

// A switch with a tick, as the inbox menu's switches are.
const Switch = ({
	icon,
	label,
	detail,
	title,
	checked,
	onChange,
}: {
	icon: ReactNode;
	label: string;
	detail: string | null;
	title?: string;
	checked: boolean;
	onChange: (on: boolean) => void;
}) => (
	<Menu.CheckboxItem
		closeOnClick
		checked={checked}
		onCheckedChange={onChange}
		title={title}
		className={MENU_ITEM}
	>
		{icon}
		<Words label={label} detail={detail} />
		<span className="flex size-[13px] shrink-0 items-center justify-center">
			<Menu.CheckboxItemIndicator>
				<Check aria-hidden size={13} strokeWidth={2.6} className="text-primary" />
			</Menu.CheckboxItemIndicator>
		</span>
	</Menu.CheckboxItem>
);

// Where the agent compacts its conversation: its device's default, a point,
// its model's own, or one you type after Custom…. The trigger says where
// that is now.
const CompactAtItem = ({
	agent,
	change,
}: {
	agent: Agent;
	change: (next: InboxChange) => void;
}) => {
	const services = useServices();
	const view = useView((s) => s.view);
	const own = inboxOf(agent).compact_at;
	const value = compactAtValue(own);
	const options = compactAtOptions(own, agentDeviceCompactAt(view, agent));
	const points = options.filter((option) => option.value !== COMPACT_AT_CUSTOM);
	const custom = options.find((option) => option.value === COMPACT_AT_CUSTOM);
	const ask = () => {
		void requestCompactAt(services, {
			title: translate("Compact at"),
			detail: compactSoonerDetail(),
			tokens: agentCompactsAt(view, agent),
		}).then((tokens) => {
			if (tokens !== null && tokens !== own) change({ change: "compact_at", tokens });
		});
	};
	return (
		<Menu.SubmenuRoot>
			<Menu.SubmenuTrigger className={MENU_ITEM}>
				<Shrink aria-hidden size={13} strokeWidth={2} className={ICON} />
				<span className={cn(LABEL, "min-w-0 flex-1 truncate")}>
					{translate("Compact at")}
				</span>
				<span className="shrink-0 text-[11px] text-muted-foreground">
					{compactAtLabel(agentCompactsAt(view, agent))}
				</span>
				<ChevronRight aria-hidden size={12} strokeWidth={2.4} className={ICON} />
			</Menu.SubmenuTrigger>
			<Menu.Portal>
				<Menu.Positioner side="right" align="start" sideOffset={4} className="z-[130]">
					<Menu.Popup className={cn(MENU_POPUP, "w-[240px]")}>
						<Menu.RadioGroup
							value={value}
							onValueChange={(picked: string) => {
								if (picked !== value)
									change({ change: "compact_at", tokens: compactAtFrom(picked) });
							}}
						>
							{points.map((option) => (
								<Menu.RadioItem
									key={option.value}
									value={option.value}
									className={MENU_ITEM}
								>
									<Words label={option.label} detail={option.detail ?? null} />
									<Tick />
								</Menu.RadioItem>
							))}
						</Menu.RadioGroup>
						{custom ? (
							<>
								<Menu.Separator className={SEPARATOR} />
								<Menu.Item onClick={ask} className={MENU_ITEM}>
									<Words label={custom.label} detail={null} />
								</Menu.Item>
							</>
						) : null}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.SubmenuRoot>
	);
};

/**
 * The agent's memory and CPU items, between separators. `separators` says
 * whether one goes after them too, as when other items follow. `details`
 * shows what each switch does under it, where the menu has room; without
 * it the words show as you point at the item. `onFail` shows why something
 * didn't happen.
 */
export const AgentLimitsItems = ({
	agent,
	separators = "before",
	details = false,
	onFail,
}: {
	agent: AgentId;
	separators?: "before" | "around";
	details?: boolean;
	onFail: (text: string) => void;
}) => {
	useI18n();
	const services = useServices();
	const view = useView((s) => s.view);
	const found = view.tables.agent.get(agent);
	if (!found) return null;
	const change = (next: InboxChange) => runSteps(services, [{ agents: [agent], change: next }]);
	const compacts = takesCompactAt(view, found) ? (
		<CompactAtItem agent={found} change={change} />
	) : null;
	if (!hasAgentLimits(view, found)) {
		if (!compacts) return null;
		return (
			<>
				<Menu.Separator className={SEPARATOR} />
				{compacts}
				{separators === "around" ? <Menu.Separator className={SEPARATOR} /> : null}
			</>
		);
	}
	const inbox = inboxOf(found);
	const limit = memoryLimitValue(inbox.memory_limit);
	const options = memoryLimitOptions(inbox.memory_limit);
	const current = options.find((option) => option.value === limit);
	const processes = (found.usage?.top ?? []).slice(0, MENU_PROCESSES);
	const restarting = restartCli(view, found);
	const restartText = restartDetail(view, found);
	const full = fullSpeedDetail();
	const keep = keepLoadedDetail();
	return (
		<>
			<Menu.Separator className={SEPARATOR} />
			<UsageHeader agent={found} />
			{processes.map((process) => (
				<ProcessItem
					key={processKey(process)}
					agent={found}
					process={process}
					onFail={onFail}
				/>
			))}
			<Switch
				icon={<Gauge aria-hidden size={13} strokeWidth={2} className={ICON} />}
				label={translate("Full speed")}
				detail={details ? full : null}
				title={details ? undefined : full}
				checked={inbox.full_speed === true}
				onChange={(on) => change({ change: "full_speed", on })}
			/>
			<Menu.SubmenuRoot>
				<Menu.SubmenuTrigger className={MENU_ITEM}>
					<MemoryStick aria-hidden size={13} strokeWidth={2} className={ICON} />
					<span className={cn(LABEL, "min-w-0 flex-1 truncate")}>
						{translate("Memory limit")}
					</span>
					<span className="shrink-0 text-[11px] text-muted-foreground">
						{current?.label}
					</span>
					<ChevronRight aria-hidden size={12} strokeWidth={2.4} className={ICON} />
				</Menu.SubmenuTrigger>
				<Menu.Portal>
					<Menu.Positioner side="right" align="start" sideOffset={4} className="z-[130]">
						<Menu.Popup className={cn(MENU_POPUP, "w-[260px]")}>
							<Menu.RadioGroup
								value={limit}
								onValueChange={(value: string) => {
									if (value !== limit)
										change({
											change: "memory_limit",
											limit: memoryLimitFrom(value),
										});
								}}
							>
								{options.map((option) => (
									<Menu.RadioItem
										key={option.value}
										value={option.value}
										className={MENU_ITEM}
									>
										<Words
											label={option.label}
											detail={option.detail ?? null}
										/>
										<Tick />
									</Menu.RadioItem>
								))}
							</Menu.RadioGroup>
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.SubmenuRoot>
			{compacts}
			<Switch
				icon={<Pin aria-hidden size={13} strokeWidth={2} className={ICON} />}
				label={translate("Keep loaded")}
				detail={details ? keep : null}
				title={details ? undefined : keep}
				checked={inbox.keep_loaded === true}
				onChange={(on) => change({ change: "keep_loaded", on })}
			/>
			<Menu.Item
				disabled={restarting.off !== null}
				onClick={() => {
					void restartCliFor(services.source, agent, restarting.ask).then((why) => {
						if (why) onFail(why);
					});
				}}
				title={restarting.off ?? restartText}
				className={MENU_ITEM}
			>
				<RotateCcw aria-hidden size={13} strokeWidth={2} className={ICON} />
				<Words
					label={restarting.label}
					detail={restarting.off ?? (details ? restartText : null)}
				/>
			</Menu.Item>
			{separators === "around" ? <Menu.Separator className={SEPARATOR} /> : null}
		</>
	);
};
