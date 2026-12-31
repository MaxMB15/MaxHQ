// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where an agent stands on its priority list, as the model picker says it:
// its step, what it does next or why it stays, and what you can do about
// it. Also the line a move leaves in the conversation. `maxd` decides, and
// this only words it. The lists themselves are in `settings/priority-list`.

import type {
	Agent,
	RouteEnd,
	RouteHold,
	RouteLimit,
	RouteStep,
	RouteWhy,
	TimelineItem,
	Timestamp,
} from "../bindings";
import { t } from "../i18n";
import { VENDOR_NAME, kindName } from "../status/agent-kind";
import { formatDuration, formatFullWhen, formatWhen, sentence, withPeriod } from "../status/format";
import { accountName, WEEK } from "../status/usage";
import type { ViewState } from "../view/replica";
import { modelsOf } from "../view/select";

import { modelLabel } from "./controls";
import type { SwitchAction } from "./switching";

/** An agent's place on its list, as the model picker shows it. */
export type RouteLook = {
	/** Such as "Priority list, step 1 of 3". */
	readonly title: string;
	/** What it does next, or why it isn't on a higher step. */
	readonly note: string | null;
	readonly actions: readonly SwitchAction[];
};

/** What an account is called in a line, by its vendor once it's gone. */
const endName = (view: ViewState | null, end: RouteEnd): string => {
	const account = view?.tables.account.get(end.account);
	if (view && account) return accountName(account, view.tables.model_server);
	if (end.by_use === true) return t("a cloud service");
	return end.local === true ? kindName("local") : VENDOR_NAME[end.vendor];
};

/** A step as a line names it, such as "Codex Pro" or "Claude Max, Sonnet 5.6". */
const stepName = (view: ViewState, step: RouteStep | undefined): string => {
	const account = step && view.tables.account.get(step.account);
	if (!account) return t("another account");
	const name = accountName(account, view.tables.model_server);
	return step.model == null
		? name
		: t("{{account}}, {{model}}", {
				account: name,
				model: modelLabel(step.model, modelsOf(view, account)),
			});
};

/** A limit in a sentence, such as "weekly limit" or "weekly limit for Opus". */
const limitName = ({ window_minutes: minutes, model }: RouteLimit): string => {
	const name =
		minutes === 0
			? t("usage limit")
			: minutes === WEEK
				? t("weekly limit")
				: minutes % (24 * 60) === 0
					? t("{{days}}-day limit", { days: minutes / (24 * 60) })
					: t("{{hours}}-hour limit", { hours: Math.round(minutes / 60) });
	return model == null
		? name
		: t("{{limit}} for {{model}}", { limit: name, model: sentence(model) });
};

const holdText = (name: string, hold: RouteHold, now: Timestamp): string => {
	switch (hold.hold) {
		case "used_up":
			return hold.until == null
				? t("{{name}} has no room left.", { name })
				: t(
						"{{name}} is used up until {{when}}. The agent goes back after that, with your next message.",
						{ name, when: formatWhen(hold.until, now) }
					);
		case "little_room":
			return t("{{name}} has less than {{percent}}% free, too little to go back for.", {
				name,
				percent: hold.needs,
			});
		case "too_soon":
			return t("It just moved. It can go back to {{name}} in {{duration}}.", {
				name,
				duration: formatDuration(Math.max(60_000, hold.until - now)),
			});
		case "too_often":
			return t("It moved as often today as it may. It can go to {{name}} after {{when}}.", {
				name,
				when: formatWhen(hold.until, now),
			});
		case "busy":
			return t("It can go to {{name}} once nothing it started runs any more.", { name });
		case "new_only":
			return t("New agents go to {{name}}. This one's conversation stays unless you ask.", {
				name,
			});
		case "unknown":
			return t("Nobody read how much of {{name}} is used, so it stays.", { name });
		case "blocked":
			return t("It can't run on {{name}}: {{reason}}", {
				name,
				reason: withPeriod(hold.reason),
			});
	}
};

/** What moving now offers. */
const GO: SwitchAction = {
	id: "go",
	get label() {
		return t("Go now");
	},
	get detail() {
		return t("To the first step with room, once its turn ends.");
	},
	ask: { ask: "follow", now: true },
};

/** What an agent does in a turn, which a move waits for. */
const IN_TURN: ReadonlySet<Agent["activity"]["state"]> = new Set([
	"busy",
	"busy_in_subagents",
	"needs_input",
]);

/** What moving now offers one that left something running. */
const GO_AND_END: SwitchAction = {
	id: GO.id,
	get label() {
		return GO.label;
	},
	get detail() {
		return t("Ends what it left running, such as a dev server, and goes on there.");
	},
	ask: GO.ask,
};

const STAY: SwitchAction = {
	id: "stay",
	get label() {
		return t("Stay here");
	},
	get detail() {
		return t("Keeps this model and account until you say otherwise.");
	},
	ask: { ask: "stay" },
};

const FOLLOW: SwitchAction = {
	id: "follow",
	get label() {
		return t("Follow the list again");
	},
	get detail() {
		return t("It moves by itself from its next message on.");
	},
	ask: { ask: "follow", now: false },
};

/** Where the agent stands on its list, or null when it has none. */
export const routeLook = (view: ViewState, agent: Agent, now: Timestamp): RouteLook | null => {
	const route = agent.route;
	if (route == null || agent.parent !== null) return null;
	const { step, steps, next, held } = route;
	if (step == null)
		return {
			title: t("Priority list"),
			note: t("What it runs isn't on its list, so it stays."),
			actions: [GO],
		};
	const title = t("Priority list, step {{step}} of {{count}}", {
		step: step + 1,
		count: steps.length,
	});
	if (route.stays === true)
		return {
			title,
			note: t("It stays here, as you picked this."),
			actions: step > 0 ? [FOLLOW, GO] : [FOLLOW],
		};
	if (next != null)
		return {
			title,
			note: t("Goes to {{name}} with your next message.", {
				name: stepName(view, steps[next.step]),
			}),
			actions: [GO, STAY],
		};
	if (held == null) return { title, note: null, actions: steps.length > 1 ? [STAY] : [] };
	const go = held.by.hold === "busy" && !IN_TURN.has(agent.activity.state) ? GO_AND_END : GO;
	const stuck = held.by.hold === "used_up" || held.by.hold === "blocked";
	return {
		title,
		note: holdText(stepName(view, steps[held.step]), held.by, now),
		actions: stuck ? [STAY] : [go, STAY],
	};
};

const whyText = (why: RouteWhy, from: string, to: string): string => {
	switch (why.why) {
		case "used_up":
			return t("{{from}}'s {{limit}} is used up, so {{to}} goes on.", {
				from,
				to,
				limit: limitName(why.limit),
			});
		case "kept":
			return t(
				"{{from}}'s {{limit}} is down to the {{percent}}% you keep, so {{to}} goes on.",
				{
					from,
					to,
					percent: why.percent,
					limit: limitName(why.limit),
				}
			);
		case "ahead_of_pace":
			return t(
				"{{from}} only takes what would go unused of its {{limit}}, so {{to}} goes on.",
				{
					from,
					to,
					limit: limitName(why.limit),
				}
			);
		case "blocked":
			return t("It can't run on {{from}}, so {{to}} goes on. {{reason}}", {
				from,
				to,
				reason: withPeriod(why.reason),
			});
		case "room_again":
			return t("{{to}} has room again, so it goes on there.", { to });
		case "asked":
			return t("Goes on with {{to}}, as you asked.", { to });
	}
};

/**
 * The line where an agent moved along its list, such as "Claude Max's
 * weekly limit is used up, so Codex Pro goes on. Back when it resets on
 * Sunday 18:00." Without a view, as in an export, its accounts go by their
 * vendors.
 */
export const routedLine = (
	item: Extract<TimelineItem, { kind: "routed" }>,
	view: ViewState | null = null
): string => {
	const { moved } = item;
	const { from, to, reason } = moved;
	const same = from.account === to.account;
	// Two models of one account differ by their names alone, unless the limit names one.
	const named = "limit" in reason && reason.limit.model != null;
	const left =
		same && !named && from.model != null
			? t("{{account}}, {{model}}", { account: endName(view, from), model: from.model })
			: endName(view, from);
	const said = whyText(reason, left, same && to.model != null ? to.model : endName(view, to));
	const line = to.by_use === true ? `${said} ${t("It costs money by use.")}` : said;
	return item.back_at == null
		? line
		: `${line} ${t("Back once it has room again, on {{when}}.", { when: formatFullWhen(item.back_at) })}`;
};
