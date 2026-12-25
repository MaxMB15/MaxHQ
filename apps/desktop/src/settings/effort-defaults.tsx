// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The effort level new Claude Code and Codex agents on a device start at,
// in its New agents card, on a slider over the levels its logins list.
// Until one is picked, each agent starts at the level its model runs at
// when told none, and the slider shows the default model's. A vendor shows
// only once a login of it there lists levels, and a `maxd` from before
// effort levels can't keep one. After them, where those agents compact
// their conversation unless one has its own point, with Custom… for a point
// you type.

import { requestCompactAt } from "@/agent-limits/custom-compact";
import { useServices } from "@/app/services";
import { StepSlider } from "@/components/step-slider";

import type { DeviceId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import {
	COMPACT_AT_CUSTOM,
	compactAtDefaultFrom,
	compactAtDefaultRows,
	type CompactAtDefaults,
	compactTokens,
} from "@maxhq/shared/settings/compact-at";
import type { SettingBlock } from "@maxhq/shared/settings/device-settings";
import { effortDefaultRows, type EffortDefaults } from "@maxhq/shared/settings/effort-defaults";
import type { ViewState } from "@maxhq/shared/view/replica";

import { Row } from "./controls";
import type { Note } from "./result";
import { SettingPicker } from "./setting-picker";

export type { CompactAtDefaults, EffortDefaults };

export const EffortDefaultRows = ({
	view,
	device,
	why,
	shown,
	noteFor,
	onSave,
}: {
	view: ViewState;
	device: DeviceId;
	/** Whether they can't change now, and why. */
	why: SettingBlock;
	shown: EffortDefaults;
	noteFor: (at: keyof EffortDefaults) => Note | null;
	onSave: (at: keyof EffortDefaults, change: Partial<EffortDefaults>) => void;
}) => {
	useI18n();
	return effortDefaultRows(view, device, shown).map(
		({ vendor, field, title, sub, choices, level }) => (
			<Row key={vendor} title={title} sub={why.reason ?? sub} note={noteFor(field)}>
				<StepSlider
					label={title}
					stops={choices}
					value={level ?? ""}
					onPick={(value) => onSave(field, { [field]: value })}
					disabled={why.off}
				/>
			</Row>
		)
	);
};

/** Where Claude Code and Codex agents on a device compact, one row each. */
export const CompactAtDefaultRows = ({
	why,
	shown,
	noteFor,
	onSave,
}: {
	/** Whether they can't change now, and why. */
	why: SettingBlock;
	shown: CompactAtDefaults;
	noteFor: (at: keyof CompactAtDefaults) => Note | null;
	onSave: (at: keyof CompactAtDefaults, change: Partial<CompactAtDefaults>) => void;
}) => {
	useI18n();
	const services = useServices();
	return compactAtDefaultRows(shown).map(({ vendor, field, title, sub, value, options }) => {
		const pick = (picked: string) => {
			if (picked !== COMPACT_AT_CUSTOM) {
				onSave(field, { [field]: compactAtDefaultFrom(picked) });
				return;
			}
			void requestCompactAt(services, {
				title,
				detail: sub,
				tokens: compactTokens(shown[field]),
			}).then((tokens) => {
				if (tokens !== null && tokens !== shown[field]) onSave(field, { [field]: tokens });
			});
		};
		return (
			<Row key={vendor} title={title} sub={why.reason ?? sub} note={noteFor(field)}>
				<SettingPicker
					label={title}
					value={value}
					options={options}
					onChange={pick}
					disabled={why.off}
				/>
			</Row>
		);
	});
};
