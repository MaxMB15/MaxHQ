// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { setInterfaceOs } from "../i18n";

import { RETRY_MS } from "../data/patience";
import type { ActionResult } from "../data/source";
import { SYNC_GRACE_MS } from "../status/reach";
import { agent, attention, entities, link, MIN, NOW, workspace } from "../test/build";
import { DEFAULT_INBOX } from "../view/inbox";
import { applySnapshot } from "../view/replica";
import { type Entity, FCM_SINCE } from "../bindings";
import {
	aboutAccount,
	ALLOW_ONCE_ACTION,
	answerFromButton,
	answerPushButton,
	awaitingPushUpdate,
	buttonAnswer,
	DEFAULT_KINDS,
	DENY_ACTION,
	denyAnswer,
	FOR_HOUR_ACTION,
	denyFromButton,
	handledNotifications,
	isAccessPush,
	isReachPush,
	PUSH_KINDS,
	pushEnvironment,
	pushTarget,
	pushToken,
	pushUpdateNote,
	readKinds,
	setDenyOpensApp,
	writeKinds,
	switchKind,
	takesPushes,
	targetPayload,
} from "./push";

const AGENT = "00000000-0000-4000-8000-000000000001";
const ATTENTION = "00000000-0000-4000-8000-000000000003";
const CLAUDE = [
	{ id: "allow", label: "Allow" },
	{ id: "allow_session", label: "Allow for this session" },
	{ id: "deny", label: "Deny" },
];
const CODEX = [
	{ id: "accept", label: "Accept" },
	{ id: "decline", label: "Decline" },
	{ id: "cancel", label: "Cancel" },
];

describe("kinds", () => {
	it("starts with every kind on and keeps settings order", () => {
		expect(readKinds(null)).toEqual([
			"needs_input",
			"run_gate",
			"error",
			"finished",
			"update",
			"limit",
		]);
		const off = switchKind(DEFAULT_KINDS, "error", false);
		expect(off).toEqual(["needs_input", "run_gate", "finished", "update", "limit"]);
		expect(switchKind(off, "error", true)).toEqual(DEFAULT_KINDS);
		expect(readKinds(writeKinds(["limit", "needs_input"]))).toEqual(["needs_input", "limit"]);
		expect(readKinds(writeKinds([]))).toEqual([]);
	});

	it("turns Updates on for kinds kept before there were updates", () => {
		expect(readKinds(JSON.stringify(["limit", "needs_input", "nonsense"]))).toEqual([
			"needs_input",
			"run_gate",
			"update",
			"limit",
		]);
		expect(readKinds("[]")).toEqual(["run_gate", "update"]);
		// Kept since, with Updates off, it stays off.
		const kept = writeKinds(switchKind(DEFAULT_KINDS, "update", false));
		expect(readKinds(kept)).toEqual(["needs_input", "run_gate", "error", "finished", "limit"]);
	});

	it("turns Approvals on for kinds kept before there were approvals", () => {
		const before = JSON.stringify({
			kinds: ["needs_input", "update"],
			known: ["needs_input", "error", "finished", "update", "limit"],
		});
		expect(readKinds(before)).toEqual(["needs_input", "run_gate", "update"]);
		// Kept since, with Approvals off, it stays off.
		const kept = writeKinds(switchKind(DEFAULT_KINDS, "run_gate", false));
		expect(readKinds(kept)).not.toContain("run_gate");
		expect(PUSH_KINDS.find((each) => each.kind === "run_gate")?.label).toBe("Approvals");
	});

	it("says Finished waits until there's nothing left to wait for", () => {
		const detail = (kind: string) => PUSH_KINDS.find((each) => each.kind === kind)?.detail;
		expect(detail("finished")).toBe("Only when it has nothing left to wait for");
		expect(PUSH_KINDS.find((each) => each.kind === "update")?.label).toBe("Updates");
		expect(detail("update")).toBe("An agent asks you to look while it keeps working");
	});

	it("falls back to every kind when what was kept doesn't read", () => {
		expect(readKinds("{")).toEqual(DEFAULT_KINDS);
		expect(readKinds('"needs_input"')).toEqual(DEFAULT_KINDS);
		expect(readKinds('{"kinds":["error"]}')).toEqual(DEFAULT_KINDS);
	});

	it("says what Deny does on the phone's system", () => {
		const prompt = () => PUSH_KINDS.find((each) => each.kind === "needs_input")?.detail;
		const lead = "A permission, a question or a secret. Open it to answer. ";
		expect(prompt()).toBe(`${lead}Deny also works from the lock screen.`);
		setInterfaceOs("android");
		try {
			expect(prompt()).toBe(
				`${lead}Deny also works from the notification without opening MaxHQ, once the phone is unlocked.`
			);
			setDenyOpensApp(true);
			expect(prompt()).toBe(
				`${lead}Deny also works from the notification and opens MaxHQ once the phone is unlocked.`
			);
		} finally {
			setDenyOpensApp(false);
			setInterfaceOs(null);
		}
	});

	it("names the host from the build", () => {
		expect(pushEnvironment("development")).toBe("sandbox");
		expect(pushEnvironment("production")).toBe("production");
		expect(pushEnvironment(undefined)).toBe("production");
		expect(
			pushToken("test-not-a-real-token", "com.example.maxhq", "sandbox", ["error"])
		).toEqual({
			token: "test-not-a-real-token",
			topic: "com.example.maxhq",
			environment: "sandbox",
			kinds: ["error"],
			service: "apns",
		});
	});

	it("says an Android phone's token is FCM's", () => {
		expect(
			pushToken("test-not-a-real:token", "com.example.maxhq", "production", [], "fcm")
		).toEqual({
			token: "test-not-a-real:token",
			topic: "com.example.maxhq",
			environment: "production",
			kinds: [],
			service: "fcm",
		});
	});
});

describe("pushes through FCM", () => {
	const view = applySnapshot({
		seq: 1,
		entities: entities({
			links: [
				link({ id: "old", device: "dev-old", protocol: FCM_SINCE - 1 }),
				link({ id: "new", device: "dev-new", protocol: FCM_SINCE }),
				link({ id: "unknown", device: "dev-unknown" }),
				link({ id: "older", device: "dev-older", protocol: 20 }),
			],
		}),
	});

	it("reach only a maxd that knows FCM, or one not heard from yet", () => {
		expect(takesPushes(view, "dev-old", "fcm")).toBe(false);
		expect(takesPushes(view, "dev-new", "fcm")).toBe(true);
		expect(takesPushes(view, "dev-unknown", "fcm")).toBe(true);
		expect(takesPushes(view, "dev-old", "apns")).toBe(true);
	});

	it("name the devices to update, and only for FCM", () => {
		expect(awaitingPushUpdate(view, "fcm")).toEqual(["old", "older"]);
		expect(awaitingPushUpdate(view, "apns")).toEqual([]);
		expect(pushUpdateNote(view, "fcm")).toBe(
			"Update maxd on old and older to get their pushes on this phone."
		);
		expect(pushUpdateNote(view, "apns")).toBeNull();
		const one = applySnapshot({
			seq: 1,
			entities: entities({ links: [link({ id: "old", protocol: FCM_SINCE - 1 })] }),
		});
		expect(pushUpdateNote(one, "fcm")).toBe(
			"Update maxd on old to get its pushes on this phone."
		);
	});
});

describe("pushTarget", () => {
	const aps = { alert: { title: "MaxHQ", body: "An agent needs you" }, "thread-id": AGENT };

	it("reads what the extension opened first", () => {
		const target = pushTarget({
			aps,
			e: ATTENTION,
			m: { agent: AGENT, attention: ATTENTION, options: [...CLAUDE, { id: 4 }] },
		});
		expect(target).toEqual({ agent: AGENT, attention: ATTENTION, options: CLAUDE });
	});

	it("falls back to what maxd sent in the clear", () => {
		expect(pushTarget({ aps, e: ATTENTION, c: "sealed" })).toEqual({
			agent: AGENT,
			attention: ATTENTION,
			options: [],
		});
		expect(pushTarget({ aps })).toEqual({ agent: AGENT, attention: null, options: [] });
	});

	it("reads an Android push, whose agent comes under t", () => {
		const clear = { e: ATTENTION, t: AGENT, k: "needs_input", a: "permission", n: "note" };
		expect(pushTarget(clear)).toEqual({ agent: AGENT, attention: ATTENTION, options: [] });
		expect(
			pushTarget({ ...clear, m: { agent: AGENT, attention: ATTENTION, options: CLAUDE } })
		).toEqual({ agent: AGENT, attention: ATTENTION, options: CLAUDE });
		expect(pushTarget({ ...clear, t: "" })).toBeNull();
	});

	it("ignores a push that isn't MaxHQ's", () => {
		expect(pushTarget(null)).toBeNull();
		expect(pushTarget({ aps: { alert: "hi" } })).toBeNull();
	});

	it("reads back the note that stands in for a button", () => {
		const target = { agent: AGENT, attention: ATTENTION, options: [] };
		expect(pushTarget(targetPayload(target))).toEqual(target);
	});

	it("tells a push about an account from one about an agent", () => {
		const reset = pushTarget({ aps: { ...aps, "thread-id": "account:acc-1" } });
		expect(reset && aboutAccount(reset)).toBe(true);
		const agent = pushTarget({ aps });
		expect(agent && aboutAccount(agent)).toBe(false);
	});
});

describe("denyAnswer", () => {
	it("reads the no from the choices a push carries", () => {
		const options = [
			{ id: "a1", label: "Allow", kind: "allow_always" },
			{ id: "a2", label: "Reject", kind: "reject_once" },
		];
		const target = pushTarget({
			aps: { "thread-id": AGENT },
			m: { agent: AGENT, attention: ATTENTION, options },
		});
		expect(target?.options).toEqual(options);
		expect(denyAnswer(target?.options ?? [])).toEqual({ type: "option", id: "a2" });
	});

	it("picks the no, whatever the agent calls it", () => {
		expect(denyAnswer(CLAUDE)).toEqual({ type: "option", id: "deny" });
		expect(denyAnswer(CODEX)).toEqual({ type: "option", id: "decline" });
		expect(denyAnswer([{ id: "ok", label: "OK" }])).toBeNull();
		expect(denyAnswer([])).toBeNull();
	});
});

describe("answerFromButton", () => {
	const DONE: ActionResult = { status: "ok", data: { status: "done" } };
	const DOWN: ActionResult = {
		status: "error",
		error: { kind: "not_connected", device: "devbox" },
	};
	const NOT_IN: ActionResult = {
		status: "error",
		error: { kind: "not_found", what: "This request" },
	};
	const sequence = (...results: ActionResult[]) => {
		let calls = 0;
		const send = async () => results[Math.min(calls++, results.length - 1)] as ActionResult;
		return { send, calls: () => calls };
	};
	const noWait = async () => undefined;

	it("tries again while the link comes up and the view comes in", async () => {
		const { send, calls } = sequence(DOWN, NOT_IN, DONE);
		expect(await answerFromButton(send, 20_000, noWait)).toBe("sent");
		expect(calls()).toBe(3);
	});

	it("counts another answer coming first as sent", async () => {
		const { send } = sequence({
			status: "ok",
			data: { status: "refused", reason: "Someone else answered first" },
		});
		expect(await answerFromButton(send, 20_000, noWait)).toBe("sent");
	});

	it("gives up once its patience runs out, or on any other failure", async () => {
		const down = sequence(DOWN);
		expect(await answerFromButton(down.send, 3_000, noWait)).toBe("unreached");
		expect(down.calls()).toBe(3_000 / RETRY_MS + 1);
		const failed = sequence({ status: "error", error: { kind: "failed", message: "no" } });
		expect(await answerFromButton(failed.send, 3_000, noWait)).toBe("unreached");
		expect(await answerFromButton(() => Promise.reject(new Error("gone")))).toBe("unreached");
	});
});

describe("denyFromButton", () => {
	const DONE: ActionResult = { status: "ok", data: { status: "done" } };
	const noWait = async () => undefined;
	const target = { agent: AGENT, attention: ATTENTION, options: [] };

	it("answers with the choices the extension opened", async () => {
		const sent: unknown[] = [];
		const answer = async (...args: unknown[]) => (sent.push(args), DONE);
		const opened = { ...target, options: CODEX };
		expect(await denyFromButton(opened, () => undefined, answer, 0, noWait)).toBe("sent");
		expect(sent).toEqual([[ATTENTION, { type: "option", id: "decline" }]]);
	});

	it("waits for the view to bring the choices in", async () => {
		let looks = 0;
		const inView = () => (++looks < 3 ? undefined : CLAUDE);
		const sent: unknown[] = [];
		const answer = async (...args: unknown[]) => (sent.push(args), DONE);
		expect(await denyFromButton(target, inView, answer, 20_000, noWait)).toBe("sent");
		expect(looks).toBe(3);
		expect(sent).toEqual([[ATTENTION, { type: "option", id: "deny" }]]);
	});

	it("doesn't answer a push without a request or a fitting choice", async () => {
		const answer = async () => DONE;
		const none = { ...target, attention: null };
		expect(await denyFromButton(none, () => CLAUDE, answer, 0, noWait)).toBe("unreached");
		const ok = () => [{ id: "ok", label: "OK" }];
		expect(await denyFromButton(target, ok, answer, 0, noWait)).toBe("unreached");
		expect(await denyFromButton(target, () => undefined, answer, 2_000, noWait)).toBe(
			"unreached"
		);
	});

	it("leaves a request only its card may answer at once", async () => {
		let looks = 0;
		const inView = () => (looks++, []);
		const answer = async () => DONE;
		expect(await denyFromButton(target, inView, answer, 20_000, noWait)).toBe("unreached");
		expect(looks).toBe(1);
	});
});

describe("a reach request's push", () => {
	const REACH = [
		{ id: "allow_once", label: "Allow once", kind: "allow_once" },
		{ id: "deny", label: "Deny", kind: "reject_once" },
	];
	const DONE: ActionResult = { status: "ok", data: { status: "done" } };
	const noWait = async () => undefined;
	const target = { agent: AGENT, attention: ATTENTION, options: REACH };

	it("knows a reach request by its two choices", () => {
		expect(isReachPush(REACH)).toBe(true);
		expect(isReachPush(CLAUDE)).toBe(false);
		expect(isReachPush([...REACH, { id: "always", label: "Always" }])).toBe(false);
	});

	it("allows once only on a reach request, and denies any", () => {
		expect(buttonAnswer(ALLOW_ONCE_ACTION, REACH)).toEqual({
			type: "option",
			id: "allow_once",
		});
		expect(buttonAnswer(DENY_ACTION, REACH)).toEqual({ type: "option", id: "deny" });
		expect(buttonAnswer(ALLOW_ONCE_ACTION, CLAUDE)).toBeNull();
		expect(buttonAnswer("always", REACH)).toBeNull();
	});

	it("sends the button's answer", async () => {
		const sent: unknown[] = [];
		const answer = async (...args: unknown[]) => (sent.push(args), DONE);
		const inView = () => undefined;
		expect(await answerPushButton(ALLOW_ONCE_ACTION, target, inView, answer, 0, noWait)).toBe(
			"sent"
		);
		expect(await answerPushButton(DENY_ACTION, target, inView, answer, 0, noWait)).toBe("sent");
		expect(sent).toEqual([
			[ATTENTION, { type: "option", id: "allow_once" }],
			[ATTENTION, { type: "option", id: "deny" }],
		]);
		const other = { ...target, options: CLAUDE };
		expect(await answerPushButton(ALLOW_ONCE_ACTION, other, inView, answer, 0, noWait)).toBe(
			"unreached"
		);
	});
});

describe("an access request's push", () => {
	const ACCESS = [
		{ id: "allow_once", label: "Allow once", kind: "allow_once" },
		{ id: "allow_for:60", label: "For 1 hour", kind: "allow_always" },
		{ id: "deny", label: "Deny", kind: "reject_once" },
	];
	const DONE: ActionResult = { status: "ok", data: { status: "done" } };
	const noWait = async () => undefined;

	it("knows an access request by its three choices, never with Always", () => {
		expect(FOR_HOUR_ACTION).toBe("allow_for:60");
		expect(isAccessPush(ACCESS)).toBe(true);
		expect(isAccessPush(CLAUDE)).toBe(false);
		expect(isAccessPush([...ACCESS, { id: "always", label: "Always" }])).toBe(false);
		expect(isAccessPush(ACCESS.slice(0, 2))).toBe(false);
	});

	it("allows once or for an hour only on an access request, and denies any", () => {
		expect(buttonAnswer(ALLOW_ONCE_ACTION, ACCESS)).toEqual({
			type: "option",
			id: "allow_once",
		});
		expect(buttonAnswer(FOR_HOUR_ACTION, ACCESS)).toEqual({
			type: "option",
			id: "allow_for:60",
		});
		expect(buttonAnswer(DENY_ACTION, ACCESS)).toEqual({ type: "option", id: "deny" });
		expect(buttonAnswer(FOR_HOUR_ACTION, CLAUDE)).toBeNull();
		expect(
			buttonAnswer(FOR_HOUR_ACTION, [
				{ id: "allow_once", label: "Allow once", kind: "allow_once" },
				{ id: "deny", label: "Deny", kind: "reject_once" },
			])
		).toBeNull();
		expect(buttonAnswer("always", ACCESS)).toBeNull();
	});

	it("sends the hour from the button", async () => {
		const sent: unknown[] = [];
		const answer = async (...args: unknown[]) => (sent.push(args), DONE);
		const target = { agent: AGENT, attention: ATTENTION, options: ACCESS };
		expect(
			await answerPushButton(FOR_HOUR_ACTION, target, () => undefined, answer, 0, noWait)
		).toBe("sent");
		expect(sent).toEqual([[ATTENTION, { type: "option", id: "allow_for:60" }]]);
	});
});

describe("handledNotifications", () => {
	const view = (since: number) =>
		applySnapshot({
			seq: 1,
			entities: entities({
				agents: [agent({ id: "a1" }), agent({ id: "a2" })],
				workspaces: [workspace({ id: "w1" })],
				links: [
					link({ id: "mac", device: "dev-mac", state: { state: "connected", since } }),
				],
				attention: [attention({ id: "e-open", agent: "a2" })],
			}),
		});
	const note = (id: string, agent: string, attention: string | null) => ({
		id,
		target: { agent, attention, options: [] },
	});
	const presented = [
		note("n1", "a1", null),
		note("n2", "a2", "e-open"),
		note("n3", "a2", "e-answered"),
		note("n4", "a2", null),
		{ id: "n5", target: null },
	];

	it("clears the agent on screen, and prompts answered since", () => {
		expect(handledNotifications(presented, view(NOW - SYNC_GRACE_MS), "a1", NOW)).toEqual([
			"n1",
			"n3",
		]);
		expect(handledNotifications(presented, view(NOW - SYNC_GRACE_MS), null, NOW)).toEqual([
			"n3",
		]);
	});

	it("keeps prompts until the agent's device has synced", () => {
		expect(handledNotifications(presented, view(NOW - 1), null, NOW)).toEqual([]);
		const gone = [note("n6", "a9", "e-answered")];
		expect(handledNotifications(gone, view(NOW - SYNC_GRACE_MS), null, NOW)).toEqual([]);
	});

	describe("a run that waited for your review", () => {
		const gateView = (
			gates: string[],
			watch: "watching" | "off" | null,
			since: number,
			protocol = 90
		) =>
			applySnapshot({
				seq: 1,
				entities: [
					...entities({
						links: [
							link({
								id: "srv",
								device: "dev-srv",
								protocol,
								state: { state: "connected", since },
							}),
						],
					}),
					...gates.map((id): Entity => ({
						entity: "run_gate",
						id,
						device: "dev-srv",
						forge: "github",
						host: "github.com",
						repo: "octo/app",
						kind: "environment_review",
						environment: "macos-signing",
						run: {
							id: 42,
							attempt: 1,
							number: 58,
							workflow: "Release",
							path: null,
							title: "chore(release): v0.1.12",
							sha: "4f1c2a9",
							ref_name: "v0.1.12",
							event: "push",
							actor: "octo",
							url: "https://github.com/octo/app/actions/runs/42",
						},
						jobs: [],
						job_count: 1,
						since: NOW - MIN,
						you_may_review: true,
						reviewers: ["octo"],
						url: "https://github.com/octo/app/actions/runs/42",
					})),
					...(watch === null
						? []
						: [
								{
									entity: "run_gate_watch",
									device: "dev-srv",
									state: watch,
									login: "octo",
									repos: [],
									not_granted: [],
									checked_at: NOW,
									problem: null,
								} satisfies Entity,
							]),
				],
			});
		const gatePush = [note("g1", "run-gate:gate-1", null)];
		const synced = NOW - SYNC_GRACE_MS;

		it("stays while its gate waits, even for the agent on screen", () => {
			const waiting = gateView(["gate-1"], "watching", synced);
			expect(handledNotifications(gatePush, waiting, "run-gate:gate-1", NOW)).toEqual([]);
		});

		it("goes once the gate is gone and a device that watches has synced", () => {
			expect(
				handledNotifications(gatePush, gateView([], "watching", synced), null, NOW)
			).toEqual(["g1"]);
			// Not synced yet, so the gate may only be on its way.
			expect(
				handledNotifications(gatePush, gateView([], "watching", NOW - 1), null, NOW)
			).toEqual([]);
		});

		it("takes any device that can watch when none says it does", () => {
			expect(handledNotifications(gatePush, gateView([], null, synced), null, NOW)).toEqual([
				"g1",
			]);
			// A watch that's off says nothing either way, so the device still
			// counts; a maxd too old to watch doesn't.
			expect(handledNotifications(gatePush, gateView([], "off", synced), null, NOW)).toEqual([
				"g1",
			]);
			expect(
				handledNotifications(gatePush, gateView([], null, synced, 89), null, NOW)
			).toEqual([]);
		});
	});

	it("clears what the bell cleared on another screen", () => {
		const cleared = (since: number) =>
			applySnapshot({
				seq: 1,
				entities: entities({
					agents: [
						// Cleared from the bell after its prompt came.
						agent({
							id: "a1",
							activity: { state: "needs_input", attention: "e-cleared" },
							inbox: { ...DEFAULT_INBOX, cleared: NOW - MIN },
						}),
						// Asked again since the clear, so that prompt counts.
						agent({
							id: "a2",
							activity: { state: "needs_input", attention: "e-new" },
							inbox: { ...DEFAULT_INBOX, cleared: NOW - 3 * MIN },
						}),
						// Its finished turn was marked seen.
						agent({ id: "a3", activity: { state: "idle" } }),
						agent({ id: "a4", activity: { state: "done_unread" } }),
						agent({
							id: "a5",
							activity: { state: "waiting_for_limit_reset", resets_at: null },
						}),
						// Its update was seen, and the next one wasn't.
						agent({ id: "a6", activity: { state: "busy" }, update: null }),
						agent({
							id: "a7",
							activity: { state: "busy" },
							update: { message: "iOS passes", at: NOW - MIN },
						}),
					],
					workspaces: [workspace({ id: "w1" })],
					links: [
						link({
							id: "mac",
							device: "dev-mac",
							state: { state: "connected", since },
						}),
					],
					attention: [
						attention({ id: "e-cleared", agent: "a1" }),
						attention({ id: "e-new", agent: "a2" }),
					],
				}),
			});
		const shown = [
			note("needs-input:e-cleared", "a1", "e-cleared"),
			note("needs-input:e-new", "a2", "e-new"),
			note("done:a3", "a3", null),
			note("done:a4", "a4", null),
			note("limit:a5", "a5", null),
			note("update:a6", "a6", null),
			note("update:a7", "a7", null),
		];
		expect(handledNotifications(shown, cleared(NOW - SYNC_GRACE_MS), null, NOW)).toEqual([
			"needs-input:e-cleared",
			"done:a3",
			"update:a6",
		]);
		expect(handledNotifications(shown, cleared(NOW - 1), null, NOW)).toEqual([]);
	});
});
