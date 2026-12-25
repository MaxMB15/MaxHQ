// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent's memory and CPU in its menus: what it uses now, split into its
// CLI and the tools it started, its busiest processes with Stop, then Full
// speed, Memory limit, Compact at, Keep loaded and Restart CLI now, in the
// sidebar's menu and, as a menu of their own, in the header's More. Only for an agent whose
// device keeps limits, which a lead agent MaxHQ holds on a new enough
// `maxd` is. Compact at shows for any Claude Code or Codex lead whose
// `maxd` has it, alone when the limits don't show.

import { Cpu, Gauge, MemoryStick, Pin, RotateCcw, Shrink } from "lucide-react";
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
import { formatGb } from "@maxhq/shared/agent-limits/usage";
import { inboxOf } from "@maxhq/shared/view/inbox";

import { useServices, useView } from "@/app/services";
import {
	MenuCheckboxItem,
	MenuItem,
	MenuNote,
	MenuRadioGroup,
	MenuRadioItem,
	MenuSeparator,
	MenuSubmenu,
} from "@/components/ui/menu";
import { runSteps } from "@/sidebar/commands";

import { requestCompactAt } from "./custom-compact";
import { confirmAndStop } from "./stop";

/** The processes the menu lists, busiest first as `maxd` sends them. */
export const MENU_PROCESSES = 4;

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
			<span className="text-detail text-muted-foreground">{memorySplit(usage)}</span>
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
	const line = {
		icon: Cpu,
		label: <span className="font-mono text-[12px] font-normal">{process.name}</span>,
		detail: <span className="tabular-nums">{processDetail(process)}</span>,
	};
	if (!canStopProcess(process)) return <MenuNote {...line} end={translate("CLI")} />;
	return (
		<MenuItem
			{...line}
			end={
				<span className="rounded-chip border border-input px-1.5 py-px font-[550] text-status-error-text">
					{translate("Stop")}
				</span>
			}
			onClick={() => {
				void confirmAndStop(services, agent, process).then((why) => {
					if (why) onFail(why);
				});
			}}
		/>
	);
};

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
		<MenuSubmenu
			icon={Shrink}
			label={translate("Compact at")}
			end={compactAtLabel(agentCompactsAt(view, agent))}
		>
			<MenuRadioGroup
				value={value}
				onValueChange={(picked: string) => {
					if (picked !== value)
						change({ change: "compact_at", tokens: compactAtFrom(picked) });
				}}
			>
				{points.map((option) => (
					<MenuRadioItem
						key={option.value}
						value={option.value}
						label={option.label}
						detail={option.detail}
					/>
				))}
			</MenuRadioGroup>
			{custom ? (
				<>
					<MenuSeparator />
					<MenuItem label={custom.label} onClick={ask} />
				</>
			) : null}
		</MenuSubmenu>
	);
};

// Everything the menus show of an agent's memory and CPU, in their order.
const LimitLines = ({
	agent: found,
	compacts,
	change,
	onFail,
}: {
	agent: Agent;
	compacts: ReactNode;
	change: (next: InboxChange) => void;
	onFail: (text: string) => void;
}) => {
	const services = useServices();
	const view = useView((s) => s.view);
	const inbox = inboxOf(found);
	const limit = memoryLimitValue(inbox.memory_limit);
	const options = memoryLimitOptions(inbox.memory_limit);
	const current = options.find((option) => option.value === limit);
	const processes = (found.usage?.top ?? []).slice(0, MENU_PROCESSES);
	const restarting = restartCli(view, found);
	return (
		<>
			<UsageHeader agent={found} />
			{processes.map((process) => (
				<ProcessItem
					key={processKey(process)}
					agent={found}
					process={process}
					onFail={onFail}
				/>
			))}
			<MenuCheckboxItem
				icon={Gauge}
				label={translate("Full speed")}
				title={fullSpeedDetail()}
				checked={inbox.full_speed === true}
				onCheckedChange={(on) => change({ change: "full_speed", on })}
			/>
			<MenuSubmenu icon={MemoryStick} label={translate("Memory limit")} end={current?.label}>
				<MenuRadioGroup
					value={limit}
					onValueChange={(value: string) => {
						if (value !== limit)
							change({ change: "memory_limit", limit: memoryLimitFrom(value) });
					}}
				>
					{options.map((option) => (
						<MenuRadioItem
							key={option.value}
							value={option.value}
							label={option.label}
							detail={option.detail}
						/>
					))}
				</MenuRadioGroup>
			</MenuSubmenu>
			{compacts}
			<MenuCheckboxItem
				icon={Pin}
				label={translate("Keep loaded")}
				title={keepLoadedDetail()}
				checked={inbox.keep_loaded === true}
				onCheckedChange={(on) => change({ change: "keep_loaded", on })}
			/>
			<MenuItem
				icon={RotateCcw}
				label={restarting.label}
				detail={restarting.off}
				title={restarting.off ?? restartDetail(view, found)}
				disabled={restarting.off !== null}
				onClick={() => {
					void restartCliFor(services.source, found.id, restarting.ask).then((why) => {
						if (why) onFail(why);
					});
				}}
			/>
		</>
	);
};

/**
 * The agent's memory and CPU in one of its menus, after a line across: the
 * items themselves, or as a `submenu` of their own where the menu has much
 * else. What a switch does shows as you point at it. `onFail` shows why
 * something didn't happen.
 */
export const AgentLimitsItems = ({
	agent,
	submenu = false,
	onFail,
}: {
	agent: AgentId;
	submenu?: boolean;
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
	const { usage } = found;
	const lines = hasAgentLimits(view, found) ? (
		<LimitLines agent={found} compacts={compacts} change={change} onFail={onFail} />
	) : null;
	if (!lines && !compacts) return null;
	return (
		<>
			<MenuSeparator />
			{lines && submenu ? (
				<MenuSubmenu
					icon={Gauge}
					label={translate("Memory and CPU")}
					end={
						usage ? (
							<span className={usage.growing ? "text-status-busy-text" : undefined}>
								{formatGb(usage.memory)}
							</span>
						) : null
					}
				>
					{lines}
				</MenuSubmenu>
			) : (
				(lines ?? compacts)
			)}
		</>
	);
};
