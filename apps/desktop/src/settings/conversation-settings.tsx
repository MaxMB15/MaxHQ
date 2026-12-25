// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The In the conversation card: how much of a finished turn shows, whether
// its end says which files its edit tools edited, and whether the cards at a
// conversation's ends float over it.

import { floatingCards } from "@/agent-view/cards-pref";
import { stepsPref } from "@/agent-view/steps-pref";
import { turnEditsPref } from "@/agent-view/turn-edits-pref";
import { useServices } from "@/app/services";
import { Switch } from "@/components/ui/switch";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { STEPS_LABEL, STEPS_NAMES, STEPS_NOTE, STEPS_SHOWN } from "@maxhq/shared/settings/steps";
import {
	CARDS_FLOATING,
	CARDS_IN_STRIPS,
	CARDS_LABEL,
	CARDS_NOTE,
} from "@maxhq/shared/settings/conversation-cards";
import {
	CONVERSATION_LABEL,
	TURN_EDITS_LABEL,
	TURN_EDITS_NOTE,
} from "@maxhq/shared/settings/turn-edits";

import { Row, Section, SEG, SEG_ITEM } from "./controls";
import { StepsChoice } from "./steps-choice";

/** The card's labels, for the settings search. */
export const CONVERSATION_TERMS: readonly string[] = [
	STEPS_LABEL,
	...STEPS_SHOWN.map((shown) => STEPS_NAMES[shown]),
	TURN_EDITS_LABEL,
	CARDS_LABEL,
	CARDS_FLOATING,
	CARDS_IN_STRIPS,
];

/** Whether the cards at a conversation's ends float over it. */
const CardsRow = () => {
	useI18n();
	const services = useServices();
	const floats = floatingCards.use(services);
	return (
		<Row title={translate(CARDS_LABEL)} sub={translate(CARDS_NOTE)}>
			<div role="group" aria-label={translate(CARDS_LABEL)} className={SEG}>
				{[true, false].map((choice) => (
					<button
						key={String(choice)}
						type="button"
						aria-pressed={floats === choice}
						onClick={() => floatingCards.set(services, choice)}
						className={SEG_ITEM}
					>
						{translate(choice ? CARDS_FLOATING : CARDS_IN_STRIPS)}
					</button>
				))}
			</div>
		</Row>
	);
};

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
			<CardsRow />
		</Section>
	);
};
