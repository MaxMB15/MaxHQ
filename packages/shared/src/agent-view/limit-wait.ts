// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a wait for a usage limit says, and stopping the agent carrying on by
// itself. Waiting messages resume it, and so does its switch for continuing
// after the limit. Taking the messages back clears the wait's auto resume,
// and turning the switch off stops the message maxd would send at the reset.

import { t } from "../i18n";

import type { Account, AgentId, TimelineItem, Timestamp } from "../bindings";
import { failureFrom } from "../data/failure";
import type { ActionResult, DataSource } from "../data/source";
import { formatClock, formatDuration, formatFullWhen } from "../status/format";
import { accountName, blockingWindow, windowNoun } from "../status/usage";

/** What a wait that has ended says. */
export const limitWaitEnded = (took: number | null): string =>
	took !== null
		? t("Waited {{formatDuration_took}} for the usage limit to reset", {
				formatDuration_took: formatDuration(took),
			})
		: t("Waited for the usage limit to reset");

/** The heading of a wait still going on. */
export const limitWaitTitle = (resets: Timestamp | null): string =>
	resets !== null
		? t("Waiting for usage limit reset, resumes {{formatClock_resets}}", {
				formatClock_resets: formatClock(resets),
			})
		: t("Waiting for usage limit reset");

/** The limit an account waits at, such as "its weekly limit". */
const limitOf = (account: Account | undefined): string => {
	const blocking = account ? blockingWindow(account) : undefined;
	return blocking
		? t("its {{value1}} limit", { value1: windowNoun(blocking.minutes).replace(" window", "") })
		: t("its limit");
};

/** What a wait still going on says happens next. */
export const limitWaitBody = (
	account: Account | undefined,
	resumes: boolean,
	resets: Timestamp | null,
	now: Timestamp
): string => {
	const name = account ? accountName(account) : t("The account");
	const limit = limitOf(account);
	if (!resumes)
		return t("{{name}} is at {{limit}}. Send a message once it resets to carry on.", {
			name: name,
			limit: limit,
		});
	return resets !== null
		? t(
				"{{name}} is at {{limit}}. This agent continues on its own in {{formatDuration_Math_max_0__resets___now}}, and nothing is lost meanwhile.",
				{
					name: name,
					limit: limit,
					formatDuration_Math_max_0__resets___now: formatDuration(
						Math.max(0, resets - now)
					),
				}
			)
		: t(
				"{{name}} is at {{limit}}. This agent continues on its own once it resets, and nothing is lost meanwhile.",
				{ name: name, limit: limit }
			);
};

/**
 * What a wait says for a plan whose limit you can refill with a reset.
 * `goesOn` is whether the agent's device lets it go on as soon as you do.
 */
export const resetWaitText = (
	account: Account,
	resumes: boolean,
	resets: Timestamp | null,
	goesOn: boolean
): { readonly title: string; readonly body: string } => {
	const title = t("{{name}} is at {{limit}}", {
		name: accountName(account),
		limit: limitOf(account),
	});
	if (!resumes)
		return {
			title,
			body: t("Send a message once it resets, or after you use a reset, to carry on."),
		};
	const when = resets !== null ? formatFullWhen(resets) : null;
	if (when === null)
		return {
			title,
			body: goesOn
				? t("It goes on by itself once it resets, or right after you use a reset.")
				: t("It goes on by itself once it resets."),
		};
	return {
		title,
		body: goesOn
			? t("It goes on by itself on {{when}}, or right after you use a reset.", { when })
			: t("It goes on by itself on {{when}}.", { when }),
	};
};

/** Takes back the waiting messages one at a time, and says why one stayed. */
export const takeBack = async (
	cancel: (item: string) => Promise<ActionResult>,
	waiting: readonly TimelineItem[]
): Promise<string | null> => {
	for (const message of waiting) {
		const failure = await failureFrom(() => cancel(message.id));
		if (failure) return failure;
	}
	return null;
};

/**
 * Stops the agent carrying on by itself once the limit resets: turns its
 * switch for continuing after the limit off when `carriesOn`, then takes back
 * the waiting messages. Says why something stayed.
 */
export const stopResume = async (
	source: Pick<DataSource, "cancelQueued" | "setInbox">,
	agent: AgentId,
	waiting: readonly TimelineItem[],
	carriesOn: boolean
): Promise<string | null> => {
	if (carriesOn) {
		const failure = await failureFrom(async () => {
			const [result] = await source.setInbox([agent], {
				change: "continue_at_limit",
				on: false,
			});
			if (!result) throw new Error("It didn't go through.");
			return result;
		});
		if (failure)
			return t("Couldn't turn off continuing after the limit. {{failure}}", {
				failure: failure,
			});
	}
	const kept = await takeBack((item) => source.cancelQueued(agent, item), waiting);
	return kept ? t("Couldn't take back the waiting messages. {{kept}}", { kept: kept }) : null;
};
