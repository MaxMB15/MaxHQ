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

import { Row, Section, StatusNote } from "./controls";
import { type Custom, minutes, PresetPick, ResetRow } from "./prompts-settings";
import type { Note } from "./result";
import { deviceCardId } from "./store";

/** A number of requests typed for Custom…, from none up to `most`. */
const requests = (most: number): Custom => ({
	get unit() {
		return translate("requests");
	},
	least: 0,
	most,
});

/** The card's headings and labels, for the settings search and the guide. */
export const gitlabReadsTerms = (): string[] => [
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
	note,
	events,
	onSave,
}: {
	/** The device's name, as the sidebar shows it. */
	name: string;
	/** Whether its maxd runs GitLab events tasks, whose checks it then sets. */
	events: boolean;
	/** The device's settings for GitLab, with the defaults filled in. */
	shown: GitlabFields;
	/** Why they can't change now, such as the device being offline. */
	why: string | null;
	note: Note | null;
	onSave: (gitlab: GitlabFields) => void;
}) => {
	useI18n();
	const off = why !== null;
	const save = (change: Partial<GitlabFields>) => onSave({ ...shown, ...change });
	const wait = minutes(1, GITLAB_LIMITS.minutes);
	return (
		<Section
			title={WORDS.group}
			id={deviceCardId("gitlab-reads")}
			label={translate("GitLab settings for {{name}}", { name })}
			hint={translate("Every 2 to 10 minutes by default")}
		>
			<p className="selectable px-4 pb-2.5 text-xs text-muted-foreground">
				{why ?? WORDS.groupHint}
			</p>
			<Row title={WORDS.list} sub={WORDS.listHint}>
				<StatusNote note={note} />
				<PresetPick
					label={WORDS.list}
					value={shown.list_minutes}
					options={listOptions(shown.list_minutes)}
					custom={wait}
					onPick={(value) => save({ list_minutes: value })}
					disabled={off}
				/>
			</Row>
			<Row title={WORDS.active} sub={WORDS.activeHint}>
				<PresetPick
					label={WORDS.active}
					value={shown.active_minutes}
					options={activeOptions(shown.active_minutes)}
					custom={wait}
					onPick={(value) => save({ active_minutes: value })}
					disabled={off}
				/>
			</Row>
			<Row title={WORDS.quiet} sub={WORDS.quietHint}>
				<PresetPick
					label={WORDS.quiet}
					value={shown.quiet_minutes}
					options={quietOptions(shown.quiet_minutes)}
					custom={wait}
					onPick={(value) => save({ quiet_minutes: value })}
					disabled={off}
				/>
			</Row>
			<Row title={WORDS.reserveHour} sub={WORDS.reserveHourHint}>
				<PresetPick
					label={WORDS.reserveHour}
					value={shown.reserve_hour}
					options={reserveHourOptions(shown.reserve_hour)}
					custom={requests(GITLAB_LIMITS.reserveHour)}
					onPick={(value) => save({ reserve_hour: value })}
					disabled={off}
				/>
			</Row>
			<Row title={WORDS.reserveMinute} sub={WORDS.reserveMinuteHint}>
				<PresetPick
					label={WORDS.reserveMinute}
					value={shown.reserve_minute}
					options={reserveMinuteOptions(shown.reserve_minute)}
					custom={requests(GITLAB_LIMITS.reserveMinute)}
					onPick={(value) => save({ reserve_minute: value })}
					disabled={off}
				/>
			</Row>
			{events ? (
				<>
					<Row title={WORDS.events} sub={WORDS.eventsHint}>
						<PresetPick
							label={WORDS.events}
							value={shown.events_minutes}
							options={eventsOptions(shown.events_minutes)}
							custom={wait}
							onPick={(value) => save({ events_minutes: value })}
							disabled={off}
						/>
					</Row>
					<Row title={WORDS.backstop} sub={WORDS.backstopHint}>
						<PresetPick
							label={WORDS.backstop}
							value={shown.backstop_minutes}
							options={backstopOptions(shown.backstop_minutes)}
							custom={wait}
							onPick={(value) => save({ backstop_minutes: value })}
							disabled={off}
						/>
					</Row>
				</>
			) : null}
			<ResetRow
				disabled={off || isDefaultGitlabSettings(shown)}
				onReset={() => onSave(DEFAULT_GITLAB_SETTINGS)}
			/>
		</Section>
	);
};
