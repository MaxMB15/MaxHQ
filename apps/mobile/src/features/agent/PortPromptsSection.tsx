// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Above the conversation page: whether an agent's feed offers to forward
// the ports its processes start listening on. With it off, Ports and
// processes in the agent's More sheet still lists them, with Forward and
// Open there.

import { useI18n } from "@maxhq/shared/i18n";

import { useStore } from "zustand";

import { Card, CardRow } from "../../ui/Card";
import { Toggle } from "../../ui/Toggle";
import { keepPortPrompts, portPromptsPref } from "./port-prompts-pref";

export const PortPromptsSection = () => {
	const { t } = useI18n();

	const shown = useStore(portPromptsPref, (s) => s.shown);
	const about = t("Offer to forward or open a port an agent starts listening on.");
	return (
		<Card title={t("Above the conversation")}>
			<CardRow
				label={t("Port prompts")}
				note={
					shown
						? about
						: `${about} ${t("Off. Ports still show in Ports and processes, under More in each agent, with Forward and Open there.")}`
				}
			>
				<Toggle label={t("Port prompts")} value={shown} onChange={keepPortPrompts} />
			</CardRow>
		</Card>
	);
};
