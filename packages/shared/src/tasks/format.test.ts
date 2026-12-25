// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import type { Run, Task, TaskDelivery, Weekday } from "../bindings";
import { setLanguageChoice } from "../i18n";
import "../i18n/every-language";
import { MIN, NOW } from "../test/build";
import { emptyDraft, localZone } from "./draft";
import {
	addressHint,
	addressNote,
	checkLine,
	checkTitle,
	deliveryFacts,
	deliveryLabel,
	deliveryTone,
	fieldKind,
	fieldsNote,
	GITHUB_EVENTS,
	hiddenHookUrl,
	lastRunLine,
	makerLine,
	needsSecret,
	nextRunLine,
	onceHint,
	ownAddressHint,
	quietLine,
	relativeLine,
	runLine,
	runNote,
	scheduleLine,
	triggerLine,
	waitLine,
	webhookLine,
	zoneHint,
} from "./format";

const RULES = {
	filters: [],
	replay_key: null,
	coalesce_key: null,
	coalesce_secs: null,
	max_age_minutes: null,
	daily_runs: null,
};

const task = (over: Partial<Task>): Task => ({
	id: "t",
	name: "T",
	prompt: "p",
	trigger: { type: "every", minutes: 15 },
	target: { type: "agent", device: "d", agent: "a" },
	enabled: true,
	permission: "perm",
	made_by: { type: "user" },
	next_run: null,
	last_run: null,
	...over,
});

const at = (days: Weekday[]) =>
	({ type: "at", time: { hour: 9, minute: 5 }, days, zone: "Europe/Amsterdam" }) as const;

describe("a task that runs once", () => {
	afterEach(() => setLanguageChoice("en"));
	// A Tuesday noon, on this machine's clock.
	const now = new Date(2026, 11, 22, 12).getTime();
	const on = (day: number, hour = 18, month = 11, year = 2026) =>
		({ type: "once", at: new Date(year, month, day, hour).getTime(), zone: "UTC" }) as const;

	it("says the day as you'd say it", () => {
		const says = (trigger: ReturnType<typeof on>) => scheduleLine(trigger, now);
		expect(says(on(22))).toBe("Runs once today at 18:00");
		expect(says(on(23, 9))).toBe("Runs once tomorrow at 09:00");
		expect(says(on(24))).toBe("Runs once on Thursday at 18:00");
		expect(says(on(31))).toBe("Runs once on December 31 at 18:00");
		expect(says(on(2, 18, 0, 2027))).toBe("Runs once on January 2, 2027 at 18:00");
		// The words after "Runs", as a plan lists them.
		expect(triggerLine(on(24), undefined, now)).toBe("Once on Thursday at 18:00");
	});

	it.each([
		[
			"nl",
			"Wordt eenmalig op donderdag om 18:00 uitgevoerd",
			"vandaag om 18:00",
			"31 december",
		],
		["de", "Wird einmalig am Donnerstag um 18:00 ausgeführt", "heute um 18:00", "31. Dezember"],
		["fr", "S'exécute une fois jeudi à 18:00", "aujourd'hui à 18:00", "le 31 décembre à"],
		[
			"es",
			"Se ejecuta una vez el jueves a las 18:00",
			"hoy a las 18:00",
			"el 31 de diciembre a",
		],
	] as const)("reads right in %s", (language, thursday, today, date) => {
		setLanguageChoice(language);
		expect(scheduleLine(on(24), now)).toBe(thursday);
		expect(scheduleLine(on(22), now)).toContain(today);
		expect(scheduleLine(on(31), now)).toContain(date);
	});

	it("says it's done, and how late it ran", () => {
		const done = task({
			enabled: false,
			trigger: { ...on(22, 9), done: true },
			last_run: { at: now - 5 * MIN, outcome: "done", due: now - 185 * MIN },
		});
		expect(scheduleLine(done.trigger, now)).toBe("Once today at 09:00");
		expect(nextRunLine(done, now)).toBe("Done");
		expect(lastRunLine(done.last_run, now)).toBe("Ran 5 min ago, 3 h late");
	});

	it("hints at when it runs, or why it won't", () => {
		const draft = {
			...emptyDraft(),
			kind: "once",
			onceDay: "2026-12-24",
			onceTime: "18:00",
		} as const;
		expect(onceHint(draft, now)).toBe(`Runs once on Thursday at 18:00, in ${localZone()}.`);
		expect(onceHint(draft, on(25).at)).toBe("That time has passed. Pick a later one.");
		expect(onceHint({ ...draft, onceDay: "" }, now)).toBe("Pick a date and a time.");
		const saved = task({ trigger: { ...on(24), done: true } });
		expect(onceHint({ ...draft, saved }, on(25).at)).toBe(
			"Its time came. Pick another to run it again."
		);
	});
});

describe("checks that found nothing", () => {
	const now = new Date(2026, 11, 22, 12).getTime();
	const nine = new Date(2026, 11, 22, 9).getTime();
	const run = (over: Partial<Run>): Run => ({
		task: "t",
		cause: "timer",
		started: nine,
		ended: now,
		outcome: "nothing",
		agent: null,
		delivery: null,
		error: null,
		...over,
	});

	it("fold into one line", () => {
		expect(quietLine({ since: nine, times: 12 }, now)).toBe(
			"Checked 12 times since 09:00, nothing to do"
		);
		expect(quietLine({ since: nine, times: 1 }, now)).toBe("Checked at 09:00, nothing to do");
		expect(runLine(run({ checks: 12 }), now)).toBe(
			"Checked 12 times since 09:00, nothing to do"
		);
		expect(runNote(run({}))).toBeNull();
	});

	it("say what the last one printed, which isn't an error of the task", () => {
		expect(runNote(run({ error: "gh: not signed in" }))).toEqual({
			text: "The last one printed: gh: not signed in",
			error: false,
		});
		expect(runNote(run({ outcome: "failed", error: "The check ended with exit 2." }))).toEqual({
			text: "The check ended with exit 2.",
			error: true,
		});
	});

	it("leave other runs as they read", () => {
		expect(runLine(run({ outcome: "done" }), now)).toBe("On time, 09:00");
		const late = run({ outcome: "done", due: nine - 180 * MIN });
		expect(runLine(late, now)).toBe("3 h late, 09:00");
	});

	it("show the whole command, with nothing in it hidden", () => {
		const check = { command: "gh pr list\u202e | grep .", minutes: 5 };
		expect(checkLine({ check })).toBe("gh pr list[U+202E] | grep .");
		expect(checkLine({})).toBeNull();
	});

	it("say which folder it runs in, once the device said", () => {
		const check = { command: "make", minutes: 5 };
		expect(checkTitle({ check })).toBe("Checks first");
		const placed = { check: { ...check, folder: "/srv/app\u202e" } };
		expect(checkTitle(placed)).toBe("Checks first in /srv/app[U+202E]");
	});
});

describe("what makes a task run", () => {
	it("says the interval in minutes or hours", () => {
		expect(triggerLine({ type: "every", minutes: 15 })).toBe("Every 15 min");
		expect(triggerLine({ type: "every", minutes: 60 })).toBe("Every hour");
		expect(triggerLine({ type: "every", minutes: 180 })).toBe("Every 3 hours");
		expect(triggerLine({ type: "every", minutes: 90 })).toBe("Every 90 min");
	});

	it("says the days and time, and the zone only when it isn't yours", () => {
		expect(triggerLine(at([]), "Europe/Amsterdam")).toBe("Daily at 09:05");
		expect(
			triggerLine(
				at(["monday", "tuesday", "wednesday", "thursday", "friday"]),
				"Europe/Amsterdam"
			)
		).toBe("Weekdays at 09:05");
		expect(triggerLine(at(["wednesday", "monday"]), "UTC")).toBe(
			"Mon, Wed at 09:05 Europe/Amsterdam"
		);
	});

	it("says when a task runs in its zone under a picker on another clock", () => {
		const morning = {
			time: "23:00",
			days: new Set<Weekday>(["wednesday", "monday"]),
			zone: "Europe/Amsterdam",
		};
		expect(zoneHint(morning, "Europe/Amsterdam")).toBe(
			"In Europe/Amsterdam. No days picked runs it every day."
		);
		expect(zoneHint(morning, "America/New_York")).toBe(
			"In Europe/Amsterdam: Mon, Wed at 23:00. No days picked runs it every day."
		);
		expect(zoneHint({ ...morning, days: new Set() }, "Asia/Tokyo")).toBe(
			"In Europe/Amsterdam: Daily at 23:00. No days picked runs it every day."
		);
		expect(zoneHint({ ...morning, time: "" }, "Asia/Tokyo")).toBe(
			"In Europe/Amsterdam. No days picked runs it every day."
		);
	});

	it("names the webhook and the GitHub events", () => {
		expect(
			triggerLine({ type: "hook", on: true, signature: null, rules: RULES, hold: false })
		).toBe("On webhook");
		expect(
			triggerLine({
				type: "github_events",
				repo: "owner/repo",
				events: ["pull_request", "push"],
				rules: RULES,
			})
		).toBe("On pull requests and pushes in owner/repo");
	});

	it("says how long a task that coalesces waits", () => {
		const all = { ...RULES, coalesce_key: "all" };
		expect(waitLine(RULES, "event")).toBeNull();
		expect(waitLine(all, "request")).toBe("Waits 2 min after the first request");
		const restart = { ...all, coalesce_secs: 900, coalesce_restart: true };
		expect(waitLine(restart, "event")).toBe("Waits 15 min after the last event, 2 h at most");
		expect(waitLine({ ...restart, coalesce_secs: 45, coalesce_max_secs: 5400 }, "event")).toBe(
			"Waits 45 s after the last event, 90 min at most"
		);
		expect(
			triggerLine({
				type: "github_events",
				repo: "owner/repo",
				events: ["pull_request"],
				rules: restart,
			})
		).toBe("On pull requests in owner/repo. Waits 15 min after the last event, 2 h at most");
	});
});

describe("who made a task", () => {
	it("marks one the dispatcher or an agent made, and none you made", () => {
		expect(makerLine(task({}))).toBeNull();
		expect(makerLine(task({ by_dispatcher: true }))).toBe("Made by the dispatcher");
		const origin = {
			permission: "perm",
			by: { kind: "agent", agent: "a" },
			device: "d",
		} as const;
		expect(makerLine(task({ made_by: { type: "tools", origin } }))).toBe("Made by an agent");
	});
});

describe("when a task runs next", () => {
	it("says how long until the next run", () => {
		expect(nextRunLine(task({ next_run: NOW + 5 * MIN }), NOW)).toBe("Next run in 5m");
		expect(nextRunLine(task({ next_run: NOW + 3 * 60 * MIN }), NOW)).toBe("Next run in 3h");
		expect(nextRunLine(task({ next_run: NOW + 30_000 }), NOW)).toBe(
			"Next run in under a minute"
		);
		expect(nextRunLine(task({}), NOW)).toBe("Not scheduled");
	});

	it("says why it waits instead", () => {
		expect(nextRunLine(task({ enabled: false, next_run: NOW + MIN }), NOW)).toBe("Paused");
		expect(nextRunLine(task({ enabled: false, approval_asked: NOW }), NOW)).toBe(
			"Waits for your approval"
		);
		const hook = (on: boolean) =>
			task({ trigger: { type: "hook", on, signature: null, rules: RULES, hold: false } });
		expect(nextRunLine(hook(true), NOW)).toBe("Listening");
		expect(nextRunLine(hook(false), NOW)).toBe("Webhook off");
		expect(
			nextRunLine(
				task({
					trigger: { type: "github_events", repo: "o/r", events: ["push"], rules: RULES },
				}),
				NOW
			)
		).toBe("Watching o/r");
	});

	it("counts days far out", () => {
		expect(relativeLine(NOW + 3 * 24 * 60 * MIN, NOW)).toBe("in 3d");
	});
});

describe("how a GitHub events task hears of events", () => {
	it("says whether a webhook brings them at once, and when it last did", () => {
		const watching = task({
			trigger: { type: "github_events", repo: "o/r", events: ["push"], rules: RULES },
		});
		const heard = (webhook: { instant: boolean; last_delivery: number | null } | null) =>
			webhookLine(watching, { webhooks: webhook ? [{ task: "t", ...webhook }] : [] }, NOW);
		expect(heard({ instant: true, last_delivery: NOW - 5 * MIN })).toBe(
			"Instant through a webhook. Last delivery 5 min ago"
		);
		expect(heard({ instant: false, last_delivery: NOW - 3 * 60 * MIN })).toBe(
			"Checks every minute. Last delivery 3 h ago"
		);
		expect(heard({ instant: false, last_delivery: null })).toBe("Checks every minute");
		// Without a webhook on its repository, it polls.
		expect(heard(null)).toBe("Checks every minute");
		// An older maxd doesn't say, a paused task hears nothing, and other tasks don't listen.
		expect(webhookLine(watching, {}, NOW)).toBeNull();
		expect(webhookLine({ ...watching, enabled: false }, { webhooks: [] }, NOW)).toBeNull();
		expect(webhookLine(task({}), { webhooks: [] }, NOW)).toBeNull();
	});
});

describe("how the last run went", () => {
	it("says the outcome and when", () => {
		expect(lastRunLine(null, NOW)).toBe("No runs yet");
		expect(lastRunLine({ at: NOW - MIN, outcome: "running" }, NOW)).toBe("Running now");
		expect(lastRunLine({ at: NOW - 20 * MIN, outcome: "failed" }, NOW)).toBe(
			"Failed 20 min ago"
		);
	});
});

describe("what came of a request", () => {
	it("labels and tones each outcome", () => {
		expect(deliveryLabel("rejected_signature")).toBe("Bad signature");
		expect(deliveryTone("accepted")).toBe("good");
		expect(deliveryTone("rejected_signature")).toBe("bad");
		expect(deliveryTone("duplicate")).toBe("warn");
		expect(deliveryTone("filtered")).toBe("plain");
	});
});

describe("how a request came", () => {
	it("names its method, type, size and signature", () => {
		const delivery: TaskDelivery = {
			id: "d",
			task: "t",
			received: NOW,
			method: "POST",
			content_type: "application/json",
			body_bytes: 1200,
			outcome: "accepted",
			signature_verified: true,
			missing_fields: [],
			error: null,
		};
		expect(deliveryFacts(delivery)).toEqual([
			"POST",
			"application/json",
			"1,200 bytes",
			"signed",
		]);
		expect(
			deliveryFacts({ ...delivery, content_type: null, signature_verified: false })
		).toEqual(["POST", "1,200 bytes"]);
	});
});

describe("the GitHub events", () => {
	it("go by their webhook names", () => {
		expect(GITHUB_EVENTS.map((e) => e.event)).toContain("pull_request");
		expect(GITHUB_EVENTS.every((e) => !e.event.endsWith("Event"))).toBe(true);
	});
});

describe("a webhook's address", () => {
	it("says how a device is reached, and on Funnel whether it works", () => {
		expect(addressHint({ kind: "local" }, { state: "on", url: "http://127.0.0.1:41234" })).toBe(
			"This device only"
		);
		expect(
			addressHint({ kind: "own", base: "https://hooks.example.com" }, { state: "off" })
		).toBe("Your own address");
		expect(addressHint({ kind: "funnel" }, { state: "needs_setup", steps: [] })).toBe(
			"Funnel needs setting up"
		);
	});

	it("says who reaches a device's webhooks, and leaves Funnel's setup to its steps", () => {
		const off = { state: "off" } as const;
		expect(addressNote({ funnel: off }, "devbox")).toMatch(/^Only programs on devbox/);
		expect(
			addressNote(
				{
					address: { kind: "own", base: "https://hooks.example.com" },
					port: 41234,
					funnel: off,
				},
				"devbox"
			)
		).toBe(
			"Requests come in through https://hooks.example.com. maxd can't check that it reaches port 41234 on devbox."
		);
		expect(
			addressNote(
				{ address: { kind: "own", base: "https://h.example.com" }, funnel: off },
				"devbox"
			)
		).toMatch(/reaches the hooks port on devbox/);
		expect(addressNote({ address: { kind: "funnel" }, funnel: off }, "devbox")).toBe(
			"Funnel turns on for devbox when a webhook on it does."
		);
		expect(
			addressNote(
				{
					address: { kind: "funnel" },
					funnel: { state: "on", url: "https://devbox.example.ts.net" },
				},
				"devbox"
			)
		).toBe("Funnel is on, so requests reach devbox.");
		expect(
			addressNote(
				{ address: { kind: "funnel" }, funnel: { state: "needs_setup", steps: [] } },
				"devbox"
			)
		).toBeNull();
		expect(ownAddressHint(41234)).toMatch(/points at http:\/\/127\.0\.0\.1:41234\./);
		expect(ownAddressHint(null)).toMatch(/points at this device's hooks port\./);
	});

	it("hides the token, and shows only the path before the address works", () => {
		expect(hiddenHookUrl("task-1", { state: "on", url: "https://devbox.example.ts.net" })).toBe(
			"https://devbox.example.ts.net/maxhq/task-1/••••••"
		);
		expect(hiddenHookUrl("task-1", { state: "off" })).toBe("/maxhq/task-1/••••••");
	});
});

describe("needsSecret", () => {
	const hook = (hasSecret: boolean | null) =>
		task({
			trigger: {
				type: "hook",
				on: true,
				signature:
					hasSecret === null
						? null
						: {
								header: "x-hub-signature-256",
								encoding: "hex",
								prefix: "sha256=",
								has_secret: hasSecret,
							},
				rules: RULES,
				hold: false,
			},
		});

	it("asks for a secret only for a signed webhook whose device holds none", () => {
		expect(needsSecret(hook(false))).toBe(true);
		expect(needsSecret(hook(true))).toBe(false);
		expect(needsSecret(hook(null))).toBe(false);
		expect(needsSecret(task({}))).toBe(false);
	});
});

describe("the fields a prompt fills in", () => {
	it("says which are free text, and how they fill in", () => {
		expect(fieldKind({ expression: "body.title", free: true }, "github")).toBe("Free text");
		expect(fieldKind({ expression: "body", free: false }, "gitlab")).toBe("Structural parts");
		expect(fieldKind({ expression: "body.number", free: false }, "github")).toBe("Structural");
		expect(fieldsNote("github")).toMatch(/^Numbers, logins/);
		expect(fieldsNote("gitlab")).toMatch(/^Numbers, usernames/);
		expect(fieldsNote(null)).toMatch(/^Every value from the request/);
	});
});
