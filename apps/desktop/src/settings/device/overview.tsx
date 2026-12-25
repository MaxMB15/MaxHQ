// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The first tab of a device's settings: every device in a table, to compare
// them and to go to another, then how this one is reached and how its CLIs
// stand, whether it holds the skill library, and in the fold what the view
// knows about its connection, each to copy.

import { type Services, useServices, useViewOf } from "@/app/services";
import { ConnectionDot } from "@/components/status/dots";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

import { formatGb } from "@maxhq/shared/agent-limits/usage";
import type { DeviceId } from "@maxhq/shared/bindings";
import type { DeviceLoad } from "@maxhq/shared/data/source";
import { CLI_WORDS, cliDevice, clisLine } from "@maxhq/shared/fleet/clis";
import { percent } from "@maxhq/shared/fleet/load";
import { formatNumber, t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { useAction } from "@maxhq/shared/lib/use-action";
import { useLoads } from "@maxhq/shared/new-agent/start";
import { accountDevices } from "@maxhq/shared/settings/accounts";
import { connectionFacts } from "@maxhq/shared/settings/connection";
import { skillLibrary } from "@maxhq/shared/skills/library";
import { CONNECTION_LABEL, deviceConnection, deviceLook } from "@maxhq/shared/status/connection";
import { formatWhen } from "@maxhq/shared/status/format";
import { deviceLive } from "@maxhq/shared/test-hosts/place";
import type { EntityKind, ViewState } from "@maxhq/shared/view/replica";
import { agentCounts, deviceName, linkContext, linkForDevice } from "@maxhq/shared/view/select";

import { Row, Section } from "../controls";
import { PhoneAddress } from "../phones-settings";
import { deviceCardId, showDevice, showPlace } from "../store";
import { Value } from "../value";
import type { DeviceCardProps } from "./card";
import { showDevicePage } from "./show";

// How `device`'s CLIs stand, or a dash for one that reports none.
const clisOf = (view: ViewState, device: DeviceId, name: string): string => {
	const clis = cliDevice(view, device, name);
	return clis.rows.length > 0 ? clisLine(view, [clis]) : "–";
};

const showClis = (services: Services, device: DeviceId): void =>
	showPlace(services, { kind: "clis", device });

// What the table reads from the view.
const TABLE: readonly EntityKind[] = [
	"agent",
	"device",
	"device_link",
	"device_settings",
	"device_tools",
	"dispatcher",
	"network",
	"workspace",
];

const CELL = "px-4 py-2 whitespace-nowrap";

/** The device's CPU and memory now, or in their place why there's nothing to say. */
const LoadCells = ({
	load,
	away,
}: {
	load: DeviceLoad["load"] | undefined;
	away: string | null;
}) => {
	useI18n();
	if (away !== null) {
		return (
			<td colSpan={2} className={cn(CELL, "text-muted-foreground")}>
				{away}
			</td>
		);
	}
	return (
		<>
			<td className={cn(CELL, "tabular-nums")}>
				{load?.cpu_util == null ? "…" : percent(load.cpu_util * 100)}
			</td>
			<td className={cn(CELL, "tabular-nums")}>
				{load
					? translate("{{used}} of {{total}}", {
							used: formatGb(load.mem_total - load.mem_available),
							total: formatGb(load.mem_total),
						})
					: "…"}
			</td>
		</>
	);
};

/** Every device in a table: what it has left, its agents and its CLIs. A name goes to its settings. */
export const AllDevices = ({ current }: { current: DeviceId }) => {
	useI18n();
	const services = useServices();
	const view = useViewOf(TABLE);
	const now = useNow(5000);
	const devices = accountDevices(view).map(({ device, name }) => ({
		device,
		name,
		link: linkForDevice(view, device),
		live: deviceLive(view, device, now),
	}));
	const loads = useLoads(
		services.source,
		devices.filter(({ live }) => live).map(({ device }) => device)
	);
	const agents = agentCounts(view);
	// Why a device's load is unknown: when it last answered, or how far it got.
	const away = ({ link, live }: (typeof devices)[number]): string | null => {
		if (live || !link) return live ? null : translate("Not connected");
		const { state } = link;
		return state.state === "unreachable" && state.last_seen !== null
			? translate("Last answered {{when}}", { when: formatWhen(state.last_seen, now) })
			: CONNECTION_LABEL[deviceLook(linkContext(view, link))];
	};
	return (
		<Section title={translate("All devices")}>
			<div className="overflow-x-auto">
				<table className="w-full border-collapse text-left text-[12.5px]">
					<thead>
						<tr className="border-b border-sidebar-border text-[11.5px] text-muted-foreground">
							{["Device", "CPU", "Memory", "Agents", "Agent CLIs"].map((column) => (
								<th key={column} scope="col" className="px-4 py-1.5 font-[550]">
									{translate(column)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{devices.map((row) => (
							<tr
								key={row.device}
								className={cn(
									"border-t border-sidebar-border first:border-t-0",
									row.device === current && "bg-selected/50"
								)}
							>
								<th
									scope="row"
									className={cn(
										CELL,
										"w-full max-w-0 min-w-[160px] font-[600] text-foreground"
									)}
								>
									<button
										type="button"
										aria-current={row.device === current || undefined}
										onClick={() => showDevice(services, row.device)}
										className="hit flex max-w-full items-center gap-2 rounded-[4px] hover:underline"
									>
										{row.link ? (
											<ConnectionDot
												look={deviceLook(linkContext(view, row.link))}
												size={8}
												decorative
											/>
										) : null}
										<span className="min-w-0 truncate">{row.name}</span>
									</button>
								</th>
								<LoadCells
									load={loads.find((load) => load.device === row.device)?.load}
									away={away(row)}
								/>
								<td className={cn(CELL, "tabular-nums")}>
									{formatNumber(agents.get(row.device) ?? 0)}
								</td>
								<td className={CELL}>
									<button
										type="button"
										aria-label={translate("Show the CLIs on {{name}}", {
											name: row.name,
										})}
										onClick={() => showClis(services, row.device)}
										className="hit rounded-[4px] hover:underline"
									>
										{clisOf(view, row.device, row.name)}
									</button>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</Section>
	);
};

/** How the device is reached now and how its CLIs stand, each with the way to more. */
export const StatusCard = ({ device, name, live, view }: DeviceCardProps) => {
	useI18n();
	const services = useServices();
	const now = useNow(5000);
	const link = linkForDevice(view, device);
	const card = link ? deviceConnection(linkContext(view, link), now).card : null;
	return (
		<Section
			title={translate("Status")}
			id={deviceCardId("status")}
			label={translate("Status of {{name}}", { name })}
		>
			{/* While it doesn't answer, the note over the cards says so. */}
			{link && card && live ? (
				<Row
					title={card.title}
					sub={card.facts.map(({ label, value }) => `${label}: ${value}`).join(" · ")}
				>
					<Button onClick={() => showDevicePage(services, link.id)}>
						{translate("Show device")}
					</Button>
				</Row>
			) : null}
			<Row title={CLI_WORDS.title} sub={clisOf(view, device, name)}>
				<Button
					aria-label={translate("Show the CLIs on {{name}}", { name })}
					onClick={() => showClis(services, device)}
				>
					{translate("Show")}
				</Button>
			</Row>
		</Section>
	);
};

/** Whether the device holds the skill library, which only one does. */
export const LibraryCard = ({ device, name, live, view }: DeviceCardProps) => {
	useI18n();
	const { source } = useServices();
	const { note, busy, run } = useAction();
	const holder = skillLibrary(view)?.device ?? null;
	const move = () =>
		run(translate("Moving"), () => source.moveSkillLibrary(device), {
			done: translate("Moved"),
			failed: translate("Couldn't move it. Try again."),
		});
	return (
		<Section
			title={translate("Skill library")}
			id={deviceCardId("library")}
			label={translate("Skill library for {{name}}", { name: name })}
			hint={translate("One device holds it at a time")}
		>
			<Row
				title={translate("Holds the skill library")}
				sub={
					holder === device
						? translate(
								"{{name}} holds the skill library. To move it, turn this on for another device.",
								{ name: name }
							)
						: holder
							? translate(
									"{{deviceName}} holds it now. Turning this on moves it and its sources to {{name}}.",
									{ deviceName: deviceName(view, holder), name: name }
								)
							: translate(
									"No device holds it yet. Turning this on makes {{name}} hold it.",
									{ name: name }
								)
				}
				note={note}
			>
				<Switch
					aria-label={translate("Holds the skill library")}
					checked={holder === device}
					disabled={!live || busy || holder === device}
					onCheckedChange={(on) => {
						if (on) void move();
					}}
				/>
			</Row>
		</Section>
	);
};

/** What the view knows about how the device is reached, each to copy. */
export const ConnectionCard = ({ device, name, view }: DeviceCardProps) => {
	useI18n();
	return (
		<Section
			title={translate("Connection")}
			id={deviceCardId("connection")}
			label={translate("Connection to {{name}}", { name })}
		>
			<dl className="grid grid-cols-[150px_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 px-4 pt-2.5 pb-3.5 text-[12.5px]">
				{connectionFacts(view, device).map((fact) => (
					<div key={fact.label} className="contents">
						<dt className="text-muted-foreground">{fact.label}</dt>
						<dd className="flex min-w-0">
							<Value text={fact.value} what={fact.label} />
						</dd>
					</div>
				))}
			</dl>
			<PhoneAddress device={device} />
		</Section>
	);
};
