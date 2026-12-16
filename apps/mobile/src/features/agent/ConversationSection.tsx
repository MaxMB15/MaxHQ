// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The In the conversation page: whether the end of a turn says which files
// its edit tools edited.

import { useI18n } from "@maxhq/shared/i18n";

import {
	CONVERSATION_LABEL,
	TURN_EDITS_LABEL,
	TURN_EDITS_NOTE,
} from "@maxhq/shared/settings/turn-edits";

import { Card, CardRow } from "../../ui/Card";
import { Toggle } from "../../ui/Toggle";
import { turnEditsPref } from "./turn-edits-pref";

export const ConversationSection = () => {
	const { t } = useI18n();
	const shown = turnEditsPref.use();
	return (
		<Card title={t(CONVERSATION_LABEL)}>
			<CardRow label={t(TURN_EDITS_LABEL)} note={t(TURN_EDITS_NOTE)}>
				<Toggle label={t(TURN_EDITS_LABEL)} value={shown} onChange={turnEditsPref.set} />
			</CardRow>
		</Card>
	);
};
