// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sample data as someone sees MaxHQ the first time: one Mac, no
// projects and no agents, with its CLIs signed in, signed out or not there
// yet. An agent started in the tour's sample project plays a short script,
// so the tour can be walked through and tested without a real CLI: it reads
// the page, asks before it edits it, and makes the edit it was asked for. A
// test can also have it finish without asking, or fail. The dispatcher has
// lines of its own for what the tour asks it about that project.

import type {
	AgentId,
	AttentionAnswer,
	AttentionId,
	ChangedFile,
	ChangesAsk,
	ChangesRead,
	DeviceId,
	PlanItem,
	Timestamp,
} from "../bindings";
import type { Entity } from "../fleet/wire";
import { nameOf } from "../folders/path";
import { isSampleFolder, SAMPLE_PAGE } from "../tour/sample";

import { DISPATCHER_HOME } from "./mock-dispatcher";
import { MOCK_CLIENT, type MockTimelines, say, you } from "./mock-timeline";
import { MAC } from "./mock-view";
import type { ActionResult, Scenario } from "./source";

/** The first runs the sample data can switch to. */
export const FIRST_RUNS: readonly Scenario[] = [
	{ id: "first_run", label: "First run, signed in" },
	{ id: "first_run_signed_out", label: "First run, signed out" },
	{ id: "first_run_no_cli", label: "First run, no CLI" },
];

/** Whether a scenario is one of the first runs. */
export const isFirstRun = (scenario: string): boolean =>
	FIRST_RUNS.some(({ id }) => id === scenario);

/** The sample `entities` as one of the first runs leaves them. */
export const firstRunEntities = (
	entities: readonly Entity[],
	scenario: string,
	now: Timestamp
): Entity[] =>
	entities.flatMap((e): Entity[] => {
		switch (e.entity) {
			case "device":
				return e.id === MAC ? [e] : [];
			// The dispatcher works in a folder of its own.
			case "workspace":
				return e.id === DISPATCHER_HOME ? [e] : [];
			case "device_tasks":
				return e.device === MAC ? [{ ...e, tasks: [] }] : [];
			case "device_link":
			case "device_settings":
			case "network_access":
			case "dispatcher":
				return e.device === MAC ? [e] : [];
			case "hidden_projects":
				return e.device === MAC ? [{ ...e, projects: [], own: [] }] : [];
			case "device_tools":
				if (e.device !== MAC) return [];
				return [
					{
						...e,
						tools:
							scenario === "first_run_no_cli"
								? []
								: e.tools.filter((tool) => tool.kind.type === "agent"),
					},
				];
			case "account": {
				if (e.device !== MAC || e.vendor === "acp" || e.login === "model_server") return [];
				if (scenario === "first_run") return [e];
				// Claude's config folder shows as an account before anything is
				// installed. The others only once their CLI ran.
				if (scenario === "first_run_no_cli" && e.vendor !== "claude") return [];
				return [
					{
						...e,
						email: null,
						plan: null,
						usage: null,
						usage_failure: {
							at: now,
							reason:
								scenario === "first_run_no_cli" ? "claude not found" : "logged out",
						},
					},
				];
			}
			default:
				return [];
		}
	});

/** How the scripted agent's turn goes. */
export type SamplePlay = "asks" | "never_asks" | "fails";

/** What the dispatcher says to one of the tour's requests, and what it then does. */
export type SampleRequest = { readonly says: string; readonly items: readonly PlanItem[] };

/** What the scripted agent needs from the rest of the source. */
export type SampleAgentContext = {
	readonly now: () => Timestamp;
	readonly stepMs: number;
	readonly play: SamplePlay;
	readonly entities: () => Iterable<Entity>;
	/** Changes the sample entities and publishes the change. */
	readonly change: (edit: (base: Entity[]) => Entity[]) => void;
	readonly timelines: Pick<MockTimelines, "post" | "decide">;
};

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

/** One edit the scripted agent makes: its lines, and what it says of it. */
type Edit = { readonly hunk: readonly string[]; readonly words: string };

const HEADING: Edit = {
	hunk: [
		"@@ -7,4 +7,4 @@",
		" </head>",
		" <body>",
		"-\t<h1>Hello</h1>",
		"+\t<h1>Welcome</h1>",
		" \t<p>MaxHQ made this page for its tour.</p>",
	],
	words: "The heading says Welcome now.",
};

const FOOTER: Edit = {
	hunk: [
		"@@ -10,3 +10,4 @@",
		" \t<p>MaxHQ made this page for its tour.</p>",
		"+\t<footer>Made with MaxHQ</footer>",
		" </body>",
		" </html>",
	],
	words: "The page has a footer now.",
};

const linesOf = (edits: readonly Edit[], mark: "+" | "-"): string[] =>
	edits.flatMap(({ hunk }) => hunk.filter((line) => line.startsWith(mark)));

const countsOf = (edits: readonly Edit[]) => ({
	additions: linesOf(edits, "+").length,
	deletions: linesOf(edits, "-").length,
});

const patchOf = (edits: readonly Edit[]): string =>
	[
		`diff --git a/${SAMPLE_PAGE} b/${SAMPLE_PAGE}`,
		"index 3b18e51..7c4a013 100644",
		`--- a/${SAMPLE_PAGE}`,
		`+++ b/${SAMPLE_PAGE}`,
		...edits.flatMap(({ hunk }) => hunk),
		"",
	].join("\n");

const changedBy = (edits: readonly Edit[]): ChangedFile[] =>
	edits.length === 0
		? []
		: [
				{
					path: SAMPLE_PAGE,
					from: null,
					status: "modified",
					...countsOf(edits),
					binary: false,
					untracked: false,
					conflict: false,
					stamp: `18a3f2c0-${edits.length}`,
				},
			];

const HEAD = "9f1c2d7a0b3e4f5061728394a5b6c7d8e9f00112";

const OPTIONS = [
	{ id: "allow", label: "Allow once" },
	{ id: "session", label: "Allow for this session" },
	{ id: "deny", label: "Deny" },
];

/** Plays the agent the tour starts in the sample project. */
export const mockSampleAgent = (context: SampleAgentContext) => {
	const { now, stepMs, play, entities, change, timelines } = context;
	const prompts = new Map<AttentionId, { readonly agent: AgentId; readonly edit: Edit }>();
	// Each agent's folder, and the edits it made there so far.
	const folders = new Map<AgentId, string>();
	const edits = new Map<AgentId, readonly Edit[]>();
	let asked = 0;

	const find = (id: AgentId) => {
		const found = [...entities()].find((e) => e.entity === "agent" && e.id === id);
		return found?.entity === "agent" ? found : undefined;
	};
	const act = (id: AgentId, activity: Extract<Entity, { entity: "agent" }>["activity"]) =>
		change((base) =>
			base.map((e) =>
				e.entity === "agent" && e.id === id
					? { ...e, activity, last_activity_at: now() }
					: e
			)
		);
	// Each step runs once the one before had time to show, unless the agent
	// was stopped or deleted meanwhile.
	const later = (id: AgentId, steps: readonly (() => void)[]) =>
		steps.forEach((step, i) =>
			setTimeout(
				() => {
					const agent = find(id);
					if (agent && agent.activity.state !== "paused") step();
				},
				(i + 1) * stepMs
			)
		);

	const makes = (id: AgentId, edit: Edit) => {
		edits.set(id, [...(edits.get(id) ?? []), edit]);
		timelines.post(id, {
			kind: "file_change",
			changes: [
				{
					path: SAMPLE_PAGE,
					old_path: null,
					op: "modify",
					...countsOf([edit]),
					patch: patchOf([edit]),
				},
			],
		});
	};
	const ends = (id: AgentId, words: string) => {
		timelines.post(id, say(words));
		timelines.post(id, { kind: "turn_summary", duration_ms: 9_000, context_tokens: 14_000 });
		act(id, { state: "done_unread" });
	};
	const asks = (id: AgentId, edit: Edit) => {
		asked += 1;
		const attention = `att-sample-${asked}`;
		prompts.set(attention, { agent: id, edit });
		timelines.post(
			id,
			{
				kind: "approval",
				attention,
				approval_kind: "file_change",
				title: `Edit ${SAMPLE_PAGE}?`,
				detail: [...linesOf([edit], "-"), ...linesOf([edit], "+")]
					.map((line) => line.replace("\t", " "))
					.join("\n"),
				cwd: folders.get(id) ?? null,
				options: OPTIONS,
				decided: null,
			},
			"waiting"
		);
		change((base) => [
			...base,
			{
				entity: "attention",
				id: attention,
				agent: id,
				kind: "permission",
				summary: `Edit ${SAMPLE_PAGE}`,
				options: OPTIONS,
				accepts_text: false,
				created_at: now(),
				expires_at: null,
			},
		]);
		act(id, { state: "needs_input", attention });
	};
	/** Plays one turn: it reads the page, then asks before the edit, just makes it, or fails. */
	const turn = (id: AgentId, message: string, edit: Edit) => {
		timelines.post(id, you(message));
		later(id, [
			() => act(id, { state: "busy" }),
			() => timelines.post(id, { kind: "file_read", path: SAMPLE_PAGE, lines: null }),
			() => {
				if (play === "fails") act(id, { state: "error", reason: "exited with status 1" });
				else if (play === "asks") asks(id, edit);
				else {
					makes(id, edit);
					ends(id, edit.words);
				}
			},
		]);
	};

	return {
		/**
		 * Plays the turn of an agent started in the folder at `path` with
		 * `first`, when that's the sample project. The folder is a project of
		 * its own, as `maxd` makes of one without a remote.
		 */
		started: (id: AgentId, path: string, first: string | null): void => {
			if (!isSampleFolder(path)) return;
			folders.set(id, path);
			const project = `proj-${nameOf(path)}`;
			change((base) => [
				...base
					.filter((e) => !(e.entity === "project" && e.id === project))
					.map((e) =>
						e.entity === "workspace" &&
						e.location.type === "folder" &&
						e.location.path === path
							? { ...e, project }
							: e
					)
					// A project you start an agent in is yours.
					.map((e) =>
						e.entity === "hidden_projects" && e.own
							? { ...e, own: [...e.own, { project, at: now() }] }
							: e
					),
				{
					entity: "project",
					id: project,
					name: nameOf(path),
					repo: null,
					default_vendor: null,
					default_account: null,
					default_workspace: null,
				},
			]);
			if (first !== null) turn(id, first, HEADING);
		},
		/** Takes a message, which the scripted agent always takes for the footer. */
		message: (id: AgentId, text: string): void => {
			if (folders.has(id)) turn(id, text, FOOTER);
		},
		/** Takes an answer to the scripted agent's prompt. Null when it's another agent's. */
		answer: (event: AttentionId, answer: AttentionAnswer): ActionResult | null => {
			const prompt = prompts.get(event);
			if (!prompt) return null;
			const { agent: id, edit } = prompt;
			prompts.delete(event);
			timelines.decide(event, answer, MOCK_CLIENT);
			const yes = answer.type === "option" && answer.id !== "deny";
			change((base) => base.filter((e) => !(e.entity === "attention" && e.id === event)));
			act(id, { state: "busy" });
			later(id, [
				() => {
					if (yes) makes(id, edit);
				},
				() => ends(id, yes ? edit.words : "All right, I left it as it was."),
			]);
			return DONE;
		},
		/** The sample project's changes, or null for an agent that isn't in it. */
		changes: (id: AgentId, ask: ChangesAsk): ChangesRead | null => {
			const root = folders.get(id);
			if (root === undefined) return null;
			const made = edits.get(id) ?? [];
			const files = changedBy(made);
			if (ask.part.kind === "patches") {
				return {
					kind: "patches",
					patches: ask.part.paths.map(({ path }) =>
						files.some((file) => file.path === path)
							? { path, patch: patchOf(made), missing: null }
							: { path, patch: null, missing: "same" }
					),
				};
			}
			return {
				kind: "files",
				changes: {
					root,
					against: HEAD,
					branch: "main",
					head: HEAD,
					base: null,
					bases: [],
					upstream: null,
					ahead: 0,
					behind: 0,
					unpushed: 0,
					files,
					files_total: files.length,
					...countsOf(made),
				},
			};
		},
		/** Stops the scripted agent, as Stop agent does. */
		stop: (id: AgentId): void => {
			if (!folders.has(id)) return;
			change((base) => base.filter((e) => !(e.entity === "attention" && e.agent === id)));
			act(id, { state: "paused", reason: "by_you" });
		},
		/**
		 * What the dispatcher says and does for one of the tour's requests
		 * about a sample project, or null for any other request.
		 */
		dispatch: (device: DeviceId, text: string): SampleRequest | null => {
			const named = [...folders].find(
				([id, path]) => text.includes(nameOf(path)) && find(id) !== undefined
			);
			if (!named) return null;
			const [agent] = named;
			// By the parts of the tour's requests that are the same in every language.
			if (text.includes("Made with MaxHQ"))
				return {
					says: "I'll pass that on to your agent.",
					items: [
						{
							reason: "You asked for a footer",
							step: {
								type: "send_message",
								device,
								agent,
								text: 'Add a footer that says "Made with MaxHQ".',
							},
						},
					],
				};
			if (/\b9\b/.test(text))
				return {
					says: "Your agent will check the page every Monday.",
					items: [
						{
							reason: "You asked for a weekly check",
							step: {
								type: "schedule_task",
								device,
								name: "Check the page for typos",
								prompt: `Check ${SAMPLE_PAGE} for typos.`,
								trigger: {
									type: "at",
									days: ["monday"],
									time: { hour: 9, minute: 0 },
									zone: "Europe/Amsterdam",
								},
								target: { type: "task", target: { type: "agent", device, agent } },
							},
						},
					],
				};
			const made = edits.get(agent) ?? [];
			return {
				says:
					made.length > 0
						? made.map(({ words }) => words).join(" ")
						: "It changed nothing yet.",
				items: [],
			};
		},
	};
};
