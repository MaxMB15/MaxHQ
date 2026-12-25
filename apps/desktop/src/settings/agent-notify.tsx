// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which of a device's agents notify you, unless an agent or its project
// has a choice of its own: every agent, sessions outside your projects, and
// whether an agent may start one that's quiet. These rows stand by
// themselves, so whichever page groups the notifications can show them.

import type { NotifyLevel, NotifySettings } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { filledNotify, levelOptions, NOTIFY_WORDS } from "@maxhq/shared/notices/quiet";
import type { SettingBlock } from "@maxhq/shared/settings/device-settings";
import type { PartSave } from "@maxhq/shared/settings/use-device-save";

import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

import { Row, SEG, SEG_ITEM } from "./controls";

/** What the settings search finds here. */
export const agentNotifyTerms = (): readonly string[] => [
	NOTIFY_WORDS.group,
	NOTIFY_WORDS.agents,
	NOTIFY_WORDS.elsewhere,
	NOTIFY_WORDS.quiet,
];

/** The levels side by side, one pressed. */
const Levels = ({
	label,
	value,
	disabled,
	onPick,
}: {
	label: string;
	value: NotifyLevel;
	disabled: boolean;
	onPick: (level: NotifyLevel) => void;
}) => (
	<div role="group" aria-label={label} className={SEG}>
		{levelOptions().map((option) => (
			<button
				key={option.value}
				type="button"
				aria-pressed={value === option.value}
				className={cn(SEG_ITEM, "disabled:cursor-default disabled:opacity-60")}
				disabled={disabled}
				onClick={() => {
					if (option.value !== value) onPick(option.value);
				}}
			>
				{option.short}
			</button>
		))}
	</div>
);

/** The rows, off while the device can't take a change, with `why`. */
export const AgentNotifyRows = ({
	kept,
	why,
	saver,
}: {
	kept: NotifySettings | undefined;
	why: SettingBlock;
	saver: PartSave<"notify">;
}) => {
	useI18n();
	const shown = filledNotify(kept);
	return (
		<>
			<Row
				title={NOTIFY_WORDS.agents}
				sub={why.reason ?? NOTIFY_WORDS.agentsHint}
				note={saver.noteFor("agents")}
			>
				<Levels
					label={NOTIFY_WORDS.agents}
					value={shown.agents}
					disabled={why.off}
					onPick={(agents) => saver.save({ ...shown, agents }, "agents")}
				/>
			</Row>
			<Row
				title={NOTIFY_WORDS.elsewhere}
				sub={NOTIFY_WORDS.elsewhereHint}
				note={saver.noteFor("elsewhere")}
			>
				<Levels
					label={NOTIFY_WORDS.elsewhere}
					value={shown.elsewhere}
					disabled={why.off}
					onPick={(elsewhere) => saver.save({ ...shown, elsewhere }, "elsewhere")}
				/>
			</Row>
			<Row
				title={NOTIFY_WORDS.quiet}
				sub={NOTIFY_WORDS.quietHint}
				note={saver.noteFor("quiet_agents")}
			>
				<Switch
					aria-label={NOTIFY_WORDS.quiet}
					checked={shown.quiet_agents}
					disabled={why.off}
					onCheckedChange={(quiet_agents) =>
						saver.save({ ...shown, quiet_agents }, "quiet_agents")
					}
				/>
			</Row>
		</>
	);
};
