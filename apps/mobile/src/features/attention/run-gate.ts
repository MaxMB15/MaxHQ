// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a run gate's card in the inbox lays out, apart from React Native so
// it can be tested: the facts under its title, in the order the Mac's card
// has them, each a label and its value. The words of each value come from
// the shared card, so the phone and the Mac say the same.

import { t } from "@maxhq/shared/i18n";

import type { RunGateCard } from "@maxhq/shared/run-gates/gates";

/** One line of facts: what it is, and what it says. */
export type GateFact = { readonly label: string; readonly value: string };

/** The jobs a card names, with how many more wait, such as "sign-macos, sign-fleet +4 more". */
export const jobsLine = (card: RunGateCard): string => {
	const named = card.jobs.join(", ");
	if (card.moreJobs === 0) return named || card.jobsText;
	const more = t("+{{count, number}} more", { count: card.moreJobs });
	return named ? `${named} ${more}` : more;
};

/** The facts under a card's title, in order, leaving out what the forge didn't say. */
export const gateFacts = (card: RunGateCard): GateFact[] => {
	const facts: GateFact[] = [];
	const workflow = [card.workflow, card.file].filter(Boolean).join(" · ");
	facts.push({ label: t("Workflow"), value: `${workflow}, ${card.run}` });
	if (card.ref) facts.push({ label: t("Tag or branch"), value: card.ref });
	facts.push({
		label: t("Commit"),
		value: card.commitTitle ? `${card.sha} ${card.commitTitle}` : card.sha,
	});
	facts.push({ label: t("Environment"), value: card.environment });
	if (card.reviewers) facts.push({ label: t("Reviewers"), value: card.reviewers });
	facts.push({ label: t("Jobs"), value: jobsLine(card) });
	facts.push({ label: t("Waiting for"), value: card.waited });
	return facts;
};

/** The line under the title: the project and repository, and who started the run. */
export const gateWhere = (card: RunGateCard): string =>
	[card.project ? `${card.project} · ${card.repo}` : card.repo, card.startedBy]
		.filter(Boolean)
		.join(" · ");
