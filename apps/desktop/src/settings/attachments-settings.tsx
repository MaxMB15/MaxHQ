// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card for how long a device keeps the files in its agents'
// conversations once an agent has left the sidebar.

import { t as translate, useI18n } from "@maxhq/shared/i18n";
import {
	ATTACHMENT_WORDS,
	DEFAULT_KEEP_DAYS,
	keepDaysOptions,
} from "@maxhq/shared/settings/attachment-days";
import { RANGES } from "@maxhq/shared/settings/custom-number";
import type { SettingBlock } from "@maxhq/shared/settings/device-settings";
import type { PartSave } from "@maxhq/shared/settings/use-device-save";

import { Row, Section } from "./controls";
import { PresetPick, ResetRow } from "./preset-pick";
import { deviceCardId } from "./store";

/** The card's heading and label, for the settings search and the guide. */
export const attachmentsTerms = (): [string, ...string[]] => [
	ATTACHMENT_WORDS.title,
	ATTACHMENT_WORDS.keep,
];

/** The card on a device's tab. */
export const AttachmentsCard = ({
	name,
	days,
	why,
	saver,
}: {
	/** The device's name, as the sidebar shows it. */
	name: string;
	/** The days they stay now, or 0 for forever. */
	days: number;
	/** Whether it can't change now, and why. */
	why: SettingBlock;
	saver: PartSave<"attachment_days">;
}) => {
	useI18n();
	return (
		<Section
			title={ATTACHMENT_WORDS.title}
			id={deviceCardId("attachments")}
			label={translate("Files in conversations on {{name}}", { name })}
			hint={ATTACHMENT_WORDS.hint}
		>
			<Row
				title={ATTACHMENT_WORDS.keep}
				sub={why.reason ?? ATTACHMENT_WORDS.keepHint(name)}
				note={saver.noteFor()}
			>
				<PresetPick
					label={ATTACHMENT_WORDS.keep}
					value={days}
					options={keepDaysOptions(days)}
					range={RANGES.attachmentDays}
					onPick={(picked) => saver.save(picked)}
					disabled={why.off}
				/>
			</Row>
			<ResetRow
				disabled={why.off || days === DEFAULT_KEEP_DAYS}
				onReset={() => saver.save(DEFAULT_KEEP_DAYS)}
			/>
		</Section>
	);
};
