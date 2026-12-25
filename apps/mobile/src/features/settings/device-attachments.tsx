// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card for how long a device keeps the files in its agents'
// conversations, as the desktop's, with Reset to default once it's changed.

import { useI18n } from "@maxhq/shared/i18n";
import {
	ATTACHMENT_WORDS,
	DEFAULT_KEEP_DAYS,
	keepDaysOptions,
} from "@maxhq/shared/settings/attachment-days";
import { RANGES } from "@maxhq/shared/settings/custom-number";

import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Buttons, CardBody } from "../devices/section";
import { PresetRow } from "./custom-value";
import { type CardProps, isOff } from "./device-parts";

export const AttachmentsCard = ({ name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const off = isOff(why.attachments, lets);
	const days = shown.attachment_days;
	const keep = (picked: number) => void save("attachments", { attachment_days: picked });
	return (
		<Card
			title={ATTACHMENT_WORDS.title}
			note={ATTACHMENT_WORDS.hint}
			label={t("Files in conversations on {{name}}", { name })}
		>
			<PresetRow
				label={ATTACHMENT_WORDS.keep}
				sub={why.attachments ?? ATTACHMENT_WORDS.keepHint(name)}
				value={days}
				options={keepDaysOptions(days)}
				range={RANGES.attachmentDays}
				off={off}
				note={noteFor("attachments")}
				onSave={keep}
			/>
			{days === DEFAULT_KEEP_DAYS || off ? null : (
				<CardBody>
					<Buttons>
						<Button
							label={t("Reset to default")}
							small
							onPress={() => keep(DEFAULT_KEEP_DAYS)}
						/>
					</Buttons>
				</CardBody>
			)}
		</Card>
	);
};
