// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The In the conversation card: how much of a finished turn shows, and
// whether its end says which files its edit tools edited.

import { stepsPref } from "@/agent-view/steps-pref";
import { turnEditsPref } from "@/agent-view/turn-edits-pref";
import { useServices } from "@/app/services";
import { Switch } from "@/components/ui/switch";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { STEPS_LABEL, STEPS_NAMES, STEPS_NOTE, STEPS_SHOWN } from "@maxhq/shared/settings/steps";
import {
	CONVERSATION_LABEL,
	TURN_EDITS_LABEL,
	TURN_EDITS_NOTE,
} from "@maxhq/shared/settings/turn-edits";

import { Row, Section } from "./controls";
import { StepsChoice } from "./steps-choice";

/** The card's labels, for the settings search. */
export const CONVERSATION_TERMS: readonly string[] = [
	STEPS_LABEL,
	...STEPS_SHOWN.map((shown) => STEPS_NAMES[shown]),
	TURN_EDITS_LABEL,
];

/** The In the conversation card. */
export const ConversationSection = () => {
	useI18n();
	const services = useServices();
	const steps = stepsPref.use(services);
	const edits = turnEditsPref.use(services);
	return (
		<Section title={translate(CONVERSATION_LABEL)}>
			<Row title={translate(STEPS_LABEL)} sub={translate(STEPS_NOTE)} />
			<StepsChoice value={steps} onChange={(shown) => stepsPref.set(services, shown)} />
			<Row title={translate(TURN_EDITS_LABEL)} sub={translate(TURN_EDITS_NOTE)}>
				<Switch
					aria-label={translate(TURN_EDITS_LABEL)}
					checked={edits}
					onCheckedChange={(on) => turnEditsPref.set(services, on)}
				/>
			</Row>
		</Section>
	);
};
