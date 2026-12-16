// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The In the conversation card: whether the end of a turn says which files
// its edit tools edited.

import { turnEditsPref } from "@/agent-view/turn-edits-pref";
import { useServices } from "@/app/services";
import { Switch } from "@/components/ui/switch";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import {
	CONVERSATION_LABEL,
	TURN_EDITS_LABEL,
	TURN_EDITS_NOTE,
} from "@maxhq/shared/settings/turn-edits";

import { Row, Section } from "./controls";

/** The card's labels, for the settings search. */
export const CONVERSATION_TERMS: readonly string[] = [TURN_EDITS_LABEL];

/** The In the conversation card. */
export const ConversationSection = () => {
	useI18n();
	const services = useServices();
	const shown = turnEditsPref.use(services);
	return (
		<Section title={translate(CONVERSATION_LABEL)}>
			<Row title={translate(TURN_EDITS_LABEL)} sub={translate(TURN_EDITS_NOTE)}>
				<Switch
					aria-label={translate(TURN_EDITS_LABEL)}
					checked={shown}
					onCheckedChange={(on) => turnEditsPref.set(services, on)}
				/>
			</Row>
		</Section>
	);
};
