// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The priority list a device's agents go by unless their project or they
// themselves have another, and once there's one, the rules every list on
// the device goes by.

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { RoutingSettings } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	type FilledRouting,
	filledRouting,
	keepOptions,
	movesOptions,
	PRIORITY_WORDS,
	roomOptions,
	stayOptions,
	firstPlans,
} from "@maxhq/shared/settings/priority-list";
import { type PartSave, savePart } from "@maxhq/shared/settings/use-device-save";

import { Row, Section, StatusNote } from "../controls";
import { PrioritySteps } from "../priority-steps";
import { SettingPicker } from "../setting-picker";
import { deviceCardId } from "../store";
import type { DeviceCardProps } from "./card";

/** What the settings search finds here. */
export const priorityTerms = (): readonly [string, ...string[]] => [
	PRIORITY_WORDS.title,
	PRIORITY_WORDS.on,
	PRIORITY_WORDS.add,
	PRIORITY_WORDS.keep,
	PRIORITY_WORDS.stay,
	PRIORITY_WORDS.room,
	PRIORITY_WORDS.moves,
	PRIORITY_WORDS.notify,
];

export const PriorityListCard = ({ view, device, name, saver, why }: DeviceCardProps) => {
	const { t } = useI18n();
	const { off, reason } = why.routing;
	const shown = filledRouting(saver.shown.routing);
	const part = savePart(saver, "routing");
	const set = (change: Partial<RoutingSettings>, at: keyof RoutingSettings) =>
		part.save({ ...shown, ...change }, at);
	const first = firstPlans(view, device);
	return (
		<Section
			title={PRIORITY_WORDS.title}
			id={deviceCardId("priority-list")}
			label={t("Priority list on {{name}}", { name })}
			hint={PRIORITY_WORDS.hint}
		>
			<Row
				title={PRIORITY_WORDS.on}
				sub={reason ?? PRIORITY_WORDS.onHint}
				note={part.noteFor("on")}
			>
				<Switch
					aria-label={PRIORITY_WORDS.on}
					checked={shown.on}
					disabled={off}
					onCheckedChange={(on) => set({ on }, "on")}
				/>
			</Row>
			{shown.steps.length === 0 && first.length > 0 ? (
				<div className="flex flex-wrap gap-2 px-4 pb-3">
					{first.map(({ account, label, steps }) => (
						<Button
							key={account}
							disabled={off}
							onClick={() => set({ on: true, steps }, "on")}
						>
							{label}
						</Button>
					))}
				</div>
			) : null}
			{shown.on ? (
				<Rules view={view} device={device} shown={shown} off={off} part={part} set={set} />
			) : null}
		</Section>
	);
};

/** The device's steps and rules, once lists are on. */
const Rules = ({
	view,
	device,
	shown,
	off,
	part,
	set,
}: Pick<DeviceCardProps, "view" | "device"> & {
	shown: FilledRouting;
	off: boolean;
	part: PartSave<"routing">;
	set: (change: Partial<RoutingSettings>, at: keyof RoutingSettings) => void;
}) => {
	useI18n();
	const now = useNow(30_000);
	const said = part.noteFor("steps");
	return (
		<>
			<div className="flex flex-col gap-1 border-t border-sidebar-border px-4 pt-3 text-xs text-muted-foreground">
				<p>{PRIORITY_WORDS.intro}</p>
				<p>{PRIORITY_WORDS.same}</p>
			</div>
			<PrioritySteps
				view={view}
				device={device}
				steps={shown.steps}
				now={now}
				off={off}
				onSave={(steps) => set({ steps }, "steps")}
			/>
			{said ? (
				<div className="px-4 pb-2.5">
					<StatusNote note={said} />
				</div>
			) : null}
			{/* A project's or an agent's own list goes by these too. */}
			<Row
				title={PRIORITY_WORDS.keep}
				sub={PRIORITY_WORDS.keepHint}
				note={part.noteFor("keep_percent")}
			>
				<SettingPicker
					label={PRIORITY_WORDS.keep}
					value={String(shown.keep_percent)}
					options={keepOptions(shown.keep_percent)}
					disabled={off}
					onChange={(value) => set({ keep_percent: Number(value) }, "keep_percent")}
				/>
			</Row>
			<Row
				title={PRIORITY_WORDS.room}
				sub={PRIORITY_WORDS.roomHint}
				note={part.noteFor("room_percent")}
			>
				<SettingPicker
					label={PRIORITY_WORDS.room}
					value={String(shown.room_percent)}
					options={roomOptions(shown.room_percent)}
					disabled={off}
					onChange={(value) => set({ room_percent: Number(value) }, "room_percent")}
				/>
			</Row>
			<Row
				title={PRIORITY_WORDS.stay}
				sub={PRIORITY_WORDS.stayHint}
				note={part.noteFor("stay_minutes")}
			>
				<SettingPicker
					label={PRIORITY_WORDS.stay}
					value={String(shown.stay_minutes)}
					options={stayOptions(shown.stay_minutes)}
					disabled={off}
					onChange={(value) => set({ stay_minutes: Number(value) }, "stay_minutes")}
				/>
			</Row>
			<Row
				title={PRIORITY_WORDS.moves}
				sub={PRIORITY_WORDS.movesHint}
				note={part.noteFor("moves_a_day")}
			>
				<SettingPicker
					label={PRIORITY_WORDS.moves}
					value={String(shown.moves_a_day)}
					options={movesOptions(shown.moves_a_day)}
					disabled={off}
					onChange={(value) => set({ moves_a_day: Number(value) }, "moves_a_day")}
				/>
			</Row>
			<Row
				title={PRIORITY_WORDS.notify}
				sub={PRIORITY_WORDS.notifyHint}
				note={part.noteFor("notify")}
			>
				<Switch
					aria-label={PRIORITY_WORDS.notify}
					checked={shown.notify}
					disabled={off}
					onCheckedChange={(notify) => set({ notify }, "notify")}
				/>
			</Row>
		</>
	);
};
