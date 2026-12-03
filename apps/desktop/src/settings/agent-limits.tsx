// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agents' memory and CPU in a device's Memory settings: what its `maxd`
// does when memory runs short (Off, Gentle, Firm), an optional cap on what
// all its agents use, on Linux a cap on their cores or why it can't hold,
// then what the agents use now: a stacked bar to the scale of the device's
// memory with its legend, a pill for how short of memory it is, and the
// agents that use the most, with how their memory splits or that it keeps
// growing.

import type { AgentLimits, DeviceId } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import {
	coreCapOptions,
	memoryCapDetail,
	memoryCapFrom,
	memoryCapOptions,
	memoryModeDetail,
	MEMORY_MODES,
	memoryModeLabel,
} from "@maxhq/shared/agent-limits/settings";
import {
	deviceLimitsOf,
	pressurePill,
	topAgents,
	usageOnDevice,
} from "@maxhq/shared/agent-limits/device-usage";
import { type BarSegment, formatGb, GIB, memoryBar } from "@maxhq/shared/agent-limits/usage";
import type { EntityKind } from "@maxhq/shared/view/replica";

import { useViewOf } from "@/app/services";
import { Picker } from "@/new-agent/picker";
import { cn } from "@/lib/utils";

import { Row, SEG, SEG_ITEM, StatusNote } from "./controls";
import type { Note } from "./result";

/** The parts of the device's settings these rows save. */
export type AgentLimitsPart = "memory-mode" | "memory-cap" | "cores";

/** The rows that set the agents' limits on a device. */
export const AgentLimitRows = ({
	name,
	os,
	limits,
	why,
	capsUnavailable,
	cores,
	noteFor,
	onChange,
}: {
	/** The device's name, as the sidebar shows it. */
	name: string;
	os: string | undefined;
	limits: Required<AgentLimits>;
	/** Why they can't change now, or null when they can. */
	why: string | null;
	/** Why the device can't hold a cap, as its `maxd` says. */
	capsUnavailable: string | null;
	/** How many cores the device has, as its `maxd` says, or null when it doesn't. */
	cores: number | null;
	noteFor: (part: AgentLimitsPart) => Note | null;
	onChange: (part: AgentLimitsPart, limits: Required<AgentLimits>) => void;
}) => {
	useI18n();
	return (
		<>
			<Row
				title={translate("When {{name}} runs short of memory", { name })}
				sub={why ?? memoryModeDetail(limits.memory_mode)}
			>
				<StatusNote note={noteFor("memory-mode")} />
				<div role="group" aria-label={translate("Memory mode")} className={SEG}>
					{MEMORY_MODES.map((mode) => (
						<button
							key={mode}
							type="button"
							aria-pressed={limits.memory_mode === mode}
							disabled={why !== null}
							className={cn(SEG_ITEM, "disabled:cursor-default disabled:opacity-60")}
							onClick={() =>
								onChange("memory-mode", { ...limits, memory_mode: mode })
							}
						>
							{memoryModeLabel(mode)}
						</button>
					))}
				</div>
			</Row>
			<Row title={translate("Also cap agents at")} sub={why ?? memoryCapDetail()}>
				<StatusNote note={noteFor("memory-cap")} />
				<Picker
					label={translate("Also cap agents at")}
					value={String(limits.memory_cap_gib ?? 0)}
					options={memoryCapOptions(limits.memory_cap_gib)}
					onChange={(value) =>
						onChange("memory-cap", { ...limits, memory_cap_gib: memoryCapFrom(value) })
					}
					disabled={why !== null}
				/>
			</Row>
			{os === "linux" ? (
				<Row
					title={translate("Also cap agents' CPU at")}
					sub={
						why ??
						(capsUnavailable ? (
							<span className="text-status-busy-text">{capsUnavailable}</span>
						) : (
							translate(
								"All agents on {{name}} share at most this many cores. Only Linux holds them to it.",
								{ name }
							)
						))
					}
				>
					<StatusNote note={noteFor("cores")} />
					<Picker
						label={translate("Also cap agents' CPU at")}
						value={String(limits.cores ?? 0)}
						options={coreCapOptions(limits.cores, cores)}
						onChange={(value) => {
							const cores = Number(value);
							onChange("cores", {
								...limits,
								cores: Number.isInteger(cores) && cores > 0 ? cores : null,
							});
						}}
						disabled={why !== null}
					/>
				</Row>
			) : null}
		</>
	);
};

// What the usage reads from the view.
const KINDS: readonly EntityKind[] = ["agent", "workspace", "device"];

const PILL: Record<string, string> = {
	normal: "border-status-ready/40 bg-status-ready/10 text-status-ready-text",
	warning: "border-status-busy/45 bg-status-busy/12 text-status-busy-text",
	critical: "border-status-error/45 bg-status-error/12 text-status-error-text",
};

/** A part's colour: the agents take the chart's first four, the rest stay quiet. */
const colorOf = (segment: BarSegment, index: number): string =>
	segment.kind === "agent"
		? `var(--chart-${(index % 4) + 1})`
		: segment.kind === "maxd"
			? "var(--chart-5)"
			: "var(--status-off)";

/**
 * What the device's agents use now, to the scale of its memory, with the
 * agent cap marked. Nothing from a `maxd` that doesn't report it.
 */
export const AgentMemoryUsage = ({
	device,
	name,
	capGib,
}: {
	device: DeviceId;
	name: string;
	/** The agent cap, in GB, when one is set. */
	capGib: number | null;
}) => {
	useI18n();
	const view = useViewOf(KINDS);
	const limits = deviceLimitsOf(view, device);
	if (!limits) return null;
	const agents = usageOnDevice(view, device);
	const bar = memoryBar(limits, agents, capGib === null ? null : capGib * GIB);
	const top = topAgents(bar, agents);
	return (
		<div className="flex flex-col gap-2.5 border-t border-sidebar-border px-4 py-3">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<span className="min-w-0 flex-1 text-[12.5px] text-foreground">{bar.summary}</span>
				<span
					className={cn(
						"rounded-full border px-2 py-px text-[11px] font-[550] whitespace-nowrap",
						PILL[limits.pressure]
					)}
				>
					{pressurePill(name, limits.pressure)}
				</span>
			</div>
			<div
				role="img"
				aria-label={translate("Memory by agent")}
				className={cn(
					"relative flex h-[22px] rounded-[5px] bg-secondary",
					bar.cap ? "mt-4" : null
				)}
			>
				{bar.segments.map((segment, index) => (
					<span
						key={segment.kind === "agent" ? segment.agent : segment.kind}
						title={`${segment.label}: ${formatGb(segment.bytes)}`}
						className="h-full first:rounded-l-[5px]"
						style={{
							width: `${segment.share * 100}%`,
							background: colorOf(segment, index),
						}}
					/>
				))}
				{bar.cap ? (
					<span
						data-testid="agent-cap"
						aria-hidden
						className="absolute -top-[5px] -bottom-[5px] w-0.5 -translate-x-1/2 bg-foreground-strong"
						style={{ left: `${bar.cap.share * 100}%` }}
					>
						<span className="absolute -top-[17px] left-1/2 -translate-x-1/2 font-mono text-[10.5px] whitespace-nowrap text-foreground-strong">
							{bar.cap.label}
						</span>
					</span>
				) : null}
			</div>
			{bar.segments.length > 0 ? (
				<ul
					aria-label={translate("Legend")}
					className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11.5px] text-muted-foreground"
				>
					{bar.segments.map((segment, index) => (
						<li
							key={segment.kind === "agent" ? segment.agent : segment.kind}
							className="flex items-center gap-1.5"
						>
							<i
								aria-hidden
								className="inline-block size-[9px] rounded-[2px]"
								style={{ background: colorOf(segment, index) }}
							/>
							{segment.label}
						</li>
					))}
				</ul>
			) : null}
			{top.length > 0 ? (
				<ul aria-label={translate("Agents that use the most")} className="flex flex-col">
					{top.map((agent) => (
						<li
							key={agent.agent}
							className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 border-t border-sidebar-border py-1.5 text-[12px] first:border-t-0"
						>
							<span className="truncate text-foreground">{agent.title}</span>
							{agent.growing ? (
								<span className="text-[11.5px] font-[600] text-status-busy-text">
									{translate("Growing")}
								</span>
							) : (
								<span className="text-[11.5px] text-muted-foreground">
									{agent.split}
								</span>
							)}
							<span className="font-mono text-[11.5px] text-secondary-foreground tabular-nums">
								{formatGb(agent.bytes)}
							</span>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
};
