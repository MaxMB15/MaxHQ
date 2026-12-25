// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent asks you now, for the steps that point at it. An approval's
// buttons have the words its CLI gave them, which aren't translated, so a
// step names them the same way.

import { approvalChoices } from "../agent-view/answer";
import type { Agent } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";
import { needsYou } from "../view/select";

/** The words on an approval's buttons that allow it once and turn it down. */
type AskedButtons = { readonly yes: string; readonly no: string };

/** The words on what the agent asks you to allow, or null when it asks something else. */
export const askedButtons = (view: ViewState, agent: Agent | null): AskedButtons | null => {
	const asked = needsYou(view).find((item) => item.agent.id === agent?.id)?.attention;
	if (asked?.kind === "question") return null;
	const { primary, deny } = approvalChoices(asked?.options ?? []);
	return { yes: primary?.label ?? t("Allow once"), no: deny?.label ?? t("Deny") };
};
