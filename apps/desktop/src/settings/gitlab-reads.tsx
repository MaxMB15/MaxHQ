// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The GitLab card on a device's tab: how often its maxd reads the merge
// requests of the GitLab hosts it's signed in to, how much of each hour and
// minute it leaves for you, and on a maxd that runs GitLab events tasks how
// often it checks their projects, without a webhook and behind one.
// gitlab.com counts every request, a 304 too, against one limit for you,
// your browser, glab and git over HTTPS, so these are slower than GitHub's
// and each is a setting. Each picks from presets or a value you type, and
// Reset to default puts them all back. The card shows on a device that
// holds a GitLab sign-in.

import {
	activeOptions,
	backstopOptions,
	DEFAULT_GITLAB_SETTINGS,
	eventsOptions,
	GITLAB_LIMITS,
	GITLAB_SETTING_WORDS as WORDS,
	type GitlabFields,
	isDefaultGitlabSettings,
	listOptions,
	quietOptions,
	reserveHourOptions,
	reserveMinuteOptions,
} from "@maxhq/shared/forge/gitlab-settings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import type { Range } from "@maxhq/shared/settings/custom-number";
import type { SettingBlock } from "@maxhq/shared/settings/device-settings";
import type { PartSave } from "@maxhq/shared/settings/use-device-save";

import { Row, Section } from "./controls";
import { PresetPick, ResetRow } from "./preset-pick";
import { deviceCardId } from "./store";

/** What a typed wait between reads may be. */
const WAIT: Range = { unit: "minutes", low: 1, high: GITLAB_LIMITS.minutes };

/** The card's headings and labels, for the settings search and the guide. */
export const gitlabReadsTerms = (): [string, ...string[]] => [
	WORDS.group,
	WORDS.list,
	WORDS.active,
	WORDS.quiet,
	WORDS.reserveHour,
	WORDS.reserveMinute,
	WORDS.events,
	WORDS.backstop,
	WORDS.reset,
];

/** The GitLab card of a device's tab. */
export const GitlabReadsCard = ({
	name,
	shown,
	why,
	events,
	saver,
}: {
	/** The device's name, as the sidebar shows it. */
	name: string;
	/** Whether its maxd runs GitLab events tasks, whose checks it then sets. */
	events: boolean;
	/** The device's settings for GitLab, with the defaults filled in. */
	shown: GitlabFields;
	/** Whether they can't change now, and why. */
	why: SettingBlock;
	saver: PartSave<"gitlab">;
}) => {
	useI18n();
	const off = why.off;
	const save = <Key extends keyof GitlabFields>(key: Key, value: GitlabFields[Key]) =>
		saver.save({ ...shown, [key]: value }, key);
	return (
		<Section
			title={WORDS.group}
			id={deviceCardId("gitlab-reads")}
			label={translate("GitLab settings for {{name}}", { name })}
			hint={translate("Every 2 to 10 minutes by default")}
		>
			<p className="selectable px-4 pb-2.5 text-xs text-muted-foreground">
				{why.reason ?? WORDS.groupHint}
			</p>
			<Row title={WORDS.list} sub={WORDS.listHint} note={saver.noteFor("list_minutes")}>
				<PresetPick
					label={WORDS.list}
					value={shown.list_minutes}
					options={listOptions(shown.list_minutes)}
					range={WAIT}
					onPick={(value) => save("list_minutes", value)}
					disabled={off}
				/>
			</Row>
			<Row title={WORDS.active} sub={WORDS.activeHint} note={saver.noteFor("active_minutes")}>
				<PresetPick
					label={WORDS.active}
					value={shown.active_minutes}
					options={activeOptions(shown.active_minutes)}
					range={WAIT}
					onPick={(value) => save("active_minutes", value)}
					disabled={off}
				/>
			</Row>
			<Row title={WORDS.quiet} sub={WORDS.quietHint} note={saver.noteFor("quiet_minutes")}>
				<PresetPick
					label={WORDS.quiet}
					value={shown.quiet_minutes}
					options={quietOptions(shown.quiet_minutes)}
					range={WAIT}
					onPick={(value) => save("quiet_minutes", value)}
					disabled={off}
				/>
			</Row>
			<Row
				title={WORDS.reserveHour}
				sub={WORDS.reserveHourHint}
				note={saver.noteFor("reserve_hour")}
			>
				<PresetPick
					label={WORDS.reserveHour}
					value={shown.reserve_hour}
					options={reserveHourOptions(shown.reserve_hour)}
					range={{ unit: "requests", low: 0, high: GITLAB_LIMITS.reserveHour }}
					onPick={(value) => save("reserve_hour", value)}
					disabled={off}
				/>
			</Row>
			<Row
				title={WORDS.reserveMinute}
				sub={WORDS.reserveMinuteHint}
				note={saver.noteFor("reserve_minute")}
			>
				<PresetPick
					label={WORDS.reserveMinute}
					value={shown.reserve_minute}
					options={reserveMinuteOptions(shown.reserve_minute)}
					range={{ unit: "requests", low: 0, high: GITLAB_LIMITS.reserveMinute }}
					onPick={(value) => save("reserve_minute", value)}
					disabled={off}
				/>
			</Row>
			{events ? (
				<>
					<Row
						title={WORDS.events}
						sub={WORDS.eventsHint}
						note={saver.noteFor("events_minutes")}
					>
						<PresetPick
							label={WORDS.events}
							value={shown.events_minutes}
							options={eventsOptions(shown.events_minutes)}
							range={WAIT}
							onPick={(value) => save("events_minutes", value)}
							disabled={off}
						/>
					</Row>
					<Row
						title={WORDS.backstop}
						sub={WORDS.backstopHint}
						note={saver.noteFor("backstop_minutes")}
					>
						<PresetPick
							label={WORDS.backstop}
							value={shown.backstop_minutes}
							options={backstopOptions(shown.backstop_minutes)}
							range={WAIT}
							onPick={(value) => save("backstop_minutes", value)}
							disabled={off}
						/>
					</Row>
				</>
			) : null}
			<ResetRow
				note={saver.noteFor()}
				disabled={off || isDefaultGitlabSettings(shown)}
				onReset={() => saver.save(DEFAULT_GITLAB_SETTINGS)}
			/>
		</Section>
	);
};
