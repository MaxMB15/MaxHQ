// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which of a device's agents notify you, on the device's settings page: the
// desktop's rows, with a picker for each level.

import type { NotifyLevel, NotifySettings } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { filledNotify, levelOptions, NOTIFY_WORDS } from "@maxhq/shared/notices/quiet";

import { Card } from "../../ui/Card";
import { type CardProps, isOff, PickRow, SwitchRow } from "./device-parts";

export const AgentNotifyCard = ({ lets, why, saver }: CardProps) => {
	useI18n();
	const { shown, save, noteFor } = saver;
	const notify = filledNotify(shown.notify);
	const off = isOff(why.notify, lets);
	const set = (change: Partial<NotifySettings>) =>
		void save("notify", { notify: { ...notify, ...change } });
	const options = levelOptions();
	return (
		<Card title={NOTIFY_WORDS.group} note={NOTIFY_WORDS.hint}>
			<PickRow
				label={NOTIFY_WORDS.agents}
				sub={why.notify ?? NOTIFY_WORDS.agentsHint}
				value={notify.agents}
				options={options}
				off={off}
				note={noteFor("notify")}
				onPick={(agents) => set({ agents: agents as NotifyLevel })}
			/>
			<PickRow
				label={NOTIFY_WORDS.elsewhere}
				sub={NOTIFY_WORDS.elsewhereHint}
				value={notify.elsewhere}
				options={options}
				off={off}
				onPick={(elsewhere) => set({ elsewhere: elsewhere as NotifyLevel })}
			/>
			<SwitchRow
				label={NOTIFY_WORDS.quiet}
				sub={NOTIFY_WORDS.quietHint}
				value={notify.quiet_agents}
				off={off}
				onChange={(quiet_agents) => set({ quiet_agents })}
			/>
		</Card>
	);
};
