// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Sample data as a data source. It keeps the entities in memory, and each
// change goes out as a delta built by comparing what it sent last with what
// it holds now, the same way the backend's replica sends them.

import {
	type AccountId,
	type AcpAgent,
	type AcpAgentId,
	type Agent,
	type AgentId,
	type AgentSpec,
	type AppInfo,
	type Counting,
	type AttachmentId,
	type AttachmentKind,
	type AttachmentRef,
	type Change,
	type CloneProgress,
	type CloneState,
	type CommandRule,
	type CopyTarget,
	type Credential,
	DEFAULT_WORKTREES_FOLDER,
	type Delta,
	type DeviceId,
	type DeviceLink,
	type Inbox,
	type IgnoredFile,
	type ItemId,
	type RewindPick,
	type TimelineItem,
	type InboxChange,
	type LinkId,
	type LinkState,
	type LoginKind,
	type McpServer,
	type MoveTo,
	type MoveWork,
	type NewPlace,
	type PermissionMode,
	type ProjectId,
	type ProjectSettings,
	type SshIncludeState,
	type Timestamp,
	type Vendor,
	type WorkspaceId,
	type WorkspaceSpec,
	type WorkspaceState,
	TurnId,
} from "../bindings";
import { remoteKey } from "../clone/address";
import type { Entity } from "../fleet/wire";
import { promptLine } from "../agent-view/prompt-jump";
import { apply, inboxOf, isSnoozed } from "../view/inbox";
import { tickedFor } from "../settings/cli-updates";
import { networkReady } from "../settings/network-access";
import { workGoes } from "../agent-access/move-work";
import { mcpInTrouble } from "../agent-view/mcp";
import { narrower } from "../settings/permission";
import { idOf, keyOf as entityKey } from "../view/replica";
import { givenName } from "../ui/rename-agent";
import { runName } from "../workflow/select";
import { DEFAULT_WORKTREE_KIT, type WorktreeKit } from "../workspaces/worktrees";

import { mockCliLogins } from "./mock-cli-login";
import {
	FIRST_RUNS,
	firstRunEntities,
	isFirstRun,
	mockSampleAgent,
	type SamplePlay,
} from "./mock-first-run";
import { dispatcherEntities, mockDispatcher } from "./mock-dispatcher";
import {
	type LimitCalls,
	MOCK_MEMORY_MESSAGE,
	MOCK_WAITING_AGENT,
	mockLimitCalls,
	withMockLimits,
} from "./mock-limits";
import { mockMaking } from "./mock-making";
import { mockProcesses } from "./mock-processes";
import { MOCK_GITHUB_LOGIN, mockGithubUser, mockPulls, SIGNED_IN } from "./mock-pulls";
import { MOCK_TEST_HOST_SETTINGS, mockTestHosts } from "./mock-test-hosts";
import { isSkillScenario, mockSkills, SKILL_SCENARIOS } from "./mock-skills";
import { mockStarted } from "./mock-started";
import { mockSwitched } from "./mock-switch";
import { mockNotes } from "./mock-notes";
import { mockTasks } from "./mock-tasks";
import { createMockTimelines } from "./mock-timeline";
import { mockNodeDetail, mockRunSnapshots, mockWorkflowRuns } from "./mock-workflow";
import {
	applyScenario,
	CURSOR,
	cursorMonth,
	MAC,
	mockEntities,
	DEVBOX_NETWORK,
	DEVBOX,
	DEVBOX_POOL,
	SCENARIOS,
} from "./mock-view";
import type {
	ActionResult,
	CommandResult,
	DataSource,
	MockControls,
	TransferProgress,
} from "./source";

import { leftAfterRuns, mockDraft, readMockChanges } from "./mock-changes";
import { searchMockConversations } from "./mock-conversations";
import { checkMockFiles, findMockGitItems, findMockPaths } from "./mock-find";
import {
	mockKeptReason,
	type MockSetups,
	mockSetups,
	mockTrustAsk,
	mockWorktree,
} from "./mock-worktrees";
import { MOCK_FOUND } from "./mock-project-commands";
import { mockAgents } from "./mock-agents";
import { mockAppKeyEntities, mockAppKeys } from "./mock-app-keys";
import { mockClaims } from "./mock-claims";
import { mockSavedFiles } from "./mock-saved-files";
import { sampleSessionTerminal } from "./mock-sessions";
import { mockTerminals } from "./mock-terminals";
import { mockEditor } from "./mock-editor";
import { mockFolders } from "./mock-folders";
import { fleetScenario, PLACE_SCENARIOS, withPlaces } from "./mock-places";
import { mockNotices } from "./mock-notices";
import { mockCleanUp } from "./mock-clean-up";
import { mockCursorRules } from "./mock-cursor-rules";
import { mockUsageDays } from "./mock-usage-days";
import { mockCounting } from "./mock-counting";
import { mockResetCredits } from "./mock-reset-credits";
import { mockRewind, mockWentBack, rewindPoint } from "./mock-rewind";
import {
	MANY_FILES_AGENT,
	mockEditsLeft,
	mockFinished,
	mockRewindFiles,
	mockRewound,
	type MockRewound,
	mockUndone,
} from "./mock-rewind-files";
import { mockLinks } from "./mock-links";
import { mockNetworkAccess, mockPhone, mockPhones } from "./mock-phones";
import { CLI_SCENARIO, MOCK_CLI_UPDATES, mockCliStates, savedCliUpdates } from "./mock-clis";
import { type FleetContext, mockFleet, mockTools } from "./mock-fleet";
import { mockHostCalls } from "./mock-host-calls";
import { mockHosts } from "./mock-hosts";
import { LOADED_MODEL, MAC_SERVER, mockLocalEntities, mockLocalModels } from "./mock-local-models";
import { OUTSIDE_SAMPLE, sampleFile } from "./mock-files";

/** Settings for tests. */
export type MockOptions = {
	/** The clock. Defaults to the real one. */
	readonly now?: () => Timestamp;
	/** Whether busy agents move on their own every few seconds. Defaults to true. */
	readonly tick?: boolean;
	/** How long each step of a sample setup, restart or update takes. Defaults to 700 ms. */
	readonly stepMs?: number;
	/** The setup to start in. */
	readonly scenario?: string;
	/** How the agent in the tour's sample project behaves. It asks before its edit unless told otherwise. */
	readonly samplePlay?: SamplePlay;
	/** Where the app's version comes from. Defaults to none, as outside the app. */
	readonly appInfo?: () => Promise<AppInfo | null>;
	/** Where counting starts. Defaults to a copy that never counts, which asks nothing. */
	readonly counting?: Counting;
};

/** The sample source, which always has its extra controls. */
export type MockSource = DataSource & { readonly mock: MockControls };

// How a device's own login for each vendor reaches it.
const LOGIN_OF: Record<Vendor, LoginKind> = {
	claude: "setup_token",
	codex: "chat_gpt_sign_in",
	cursor: "cursor_api_key",
	acp: "acp_command",
};

// Where each vendor keeps its config in containers.
const CONFIG_OF: Record<Vendor, string> = {
	claude: "/home/agent/.claude",
	codex: "/home/agent/.codex",
	cursor: "/home/agent/.cursor",
	acp: "",
};

const TICK_MS = 4000;
const STEP_MS = 700;

const OK: CommandResult = { status: "ok", data: null };

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

const done = async () => DONE;

// A random ID shaped like a UUID. React Native has no crypto.randomUUID, and
// sample IDs need no strong randomness.
const randomId = (): string =>
	"xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
		const n = Math.floor(Math.random() * 16);
		return (c === "x" ? n : (n & 3) | 8).toString(16);
	});

/** Every attachment staged so far, which a request to the sample dispatcher names by ID. */
const stagedFiles = new Map<AttachmentId, AttachmentRef>();

/** Stages an attachment the way `maxd` would, so chips in the sample build come out ready. */
const staged = (name: string, mime: string | null, bytes: number): ActionResult => {
	const id = randomId();
	const kind: AttachmentKind =
		mime?.startsWith("image/") === true ? "image" : mime === "application/pdf" ? "pdf" : "file";
	const attachment: AttachmentRef = {
		id,
		name,
		kind,
		bytes,
		mime,
		path: `/Users/max/.maxhq/attachments/${id}/${name}`,
		thumbnail: null,
	};
	stagedFiles.set(id, attachment);
	return { status: "ok", data: { status: "staged", attachment } };
};

const MIME_BY_EXTENSION: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	pdf: "application/pdf",
};

/** Where the mock keeps MaxHQ's SSH files. */
const MOCK_SSH = "/Users/someone/Library/Application Support/MaxHQ/ssh";

// The editors the app knows, in its menu's order.
const MOCK_EDITORS = [
	{ id: "cursor", label: "Cursor" },
	{ id: "vscode", label: "VS Code" },
];

/** A container's `Host` entry, the shape the app writes one in. */
const mockHostBlock = (alias: string): string =>
	[
		`Host ${alias}`,
		"  User agent",
		`  ProxyCommand ssh devbox maxd proxy --guest-ssh ${alias}`,
		`  IdentityFile "${MOCK_SSH}/id_ed25519"`,
		"  IdentitiesOnly yes",
		`  UserKnownHostsFile "${MOCK_SSH}/known_hosts"`,
		`  HostKeyAlias ${alias}`,
		"  StrictHostKeyChecking yes",
		"  ForwardAgent no",
		"",
	].join("\n");

/** Guesses a staged path's type from its extension. */
const mimeOf = (path: string): string | null =>
	MIME_BY_EXTENSION[path.split(".").pop()?.toLowerCase() ?? ""] ?? null;

const notFound = (what: string): CommandResult => ({
	status: "error",
	error: { kind: "not_found", what },
});

const missing = (what: string): ActionResult => ({
	status: "error",
	error: { kind: "not_found", what },
});

const refused = (reason: string): ActionResult => ({
	status: "ok",
	data: { status: "refused", reason },
});

// Each device's settings as its maxd reports them before you change any.
const SETTINGS: Entity[] = [
	{
		entity: "device_settings",
		device: MAC,
		default_permission: "auto",
		workspace_network: null,
		workspace_pool: null,
		auto_settle_days: 5,
		snooze_at_limit: false,
		continue_claude_at_limit: false,
		continue_codex_at_limit: false,
		claude_compact_at: 0,
		codex_compact_at: 0,
		keep_awake: "charger",
		idle_release_minutes: 60,
		memory_items: 256,
		history_mib: 256,
		claude_setup_token: false,
		shell_integration: true,
		read_other_agents: true,
		every_project: false,
		claude_artifacts: true,
		dispatcher_acts: true,
		chat_gap_minutes: 30,
		reset_notice_hours: 24,
		unmarked_work: "left_running",
		workflow_quiet_minutes: 60,
		agent_guidance: true,
		chatgpt_sessions: true,
		fetch_worktrees: true,
		remembered_addresses: { days: 30, count: 8 },
		repeat_alert_minutes: 10,
		local_models: {
			idle_unload_minutes: 15,
			kv_type: "f16",
			context: 65_536,
			fewer_tools: true,
			linked_devices: true,
			default_model: { server: MAC_SERVER, model: LOADED_MODEL },
		},
		test_hosts: MOCK_TEST_HOST_SETTINGS[MAC],
		cli_updates: MOCK_CLI_UPDATES[MAC],
		tool_updates: tickedFor(MOCK_CLI_UPDATES[MAC]!),
	},
	{
		entity: "device_settings",
		device: DEVBOX,
		default_permission: "full_access",
		workspace_network: DEVBOX_NETWORK,
		workspace_pool: DEVBOX_POOL,
		auto_settle_days: 5,
		snooze_at_limit: false,
		continue_claude_at_limit: false,
		continue_codex_at_limit: false,
		claude_compact_at: 0,
		codex_compact_at: 0,
		keep_awake: "charger",
		idle_release_minutes: 60,
		memory_items: 256,
		history_mib: 256,
		// devbox holds a setup-token, so it takes them.
		claude_setup_token: true,
		shell_integration: true,
		read_other_agents: true,
		every_project: false,
		claude_artifacts: true,
		dispatcher_acts: true,
		chat_gap_minutes: 30,
		reset_notice_hours: 24,
		unmarked_work: "left_running",
		workflow_quiet_minutes: 60,
		agent_guidance: true,
		chatgpt_sessions: true,
		fetch_worktrees: true,
		remembered_addresses: { days: 30, count: 8 },
		repeat_alert_minutes: 10,
		local_models: {
			idle_unload_minutes: 15,
			kv_type: "f16",
			context: 65_536,
			fewer_tools: true,
			linked_devices: true,
			default_model: null,
		},
		test_hosts: MOCK_TEST_HOST_SETTINGS[DEVBOX],
		cli_updates: MOCK_CLI_UPDATES[DEVBOX],
		tool_updates: tickedFor(MOCK_CLI_UPDATES[DEVBOX]!),
	},
	mockNetworkAccess(MAC),
	mockNetworkAccess(DEVBOX),
	{ entity: "hidden_projects", device: MAC, projects: [] },
	{ entity: "hidden_projects", device: DEVBOX, projects: [] },
	{
		entity: "command_rules",
		project: "proj-maxhq",
		device: DEVBOX,
		rules: [
			{ command: "git show", exact: false },
			{ command: "cargo run", exact: false },
			{ command: "rm -rf target/tmp", exact: true },
		],
		edits: ["git_hooks"],
	},
];

// The steps a new container workspace shows on its way to running.
const CREATE_STEPS = [
	"Making the container",
	"Checking what it can reach",
	"Installing the tools",
	"Cloning the repo",
	"Checking it can push",
];

// What git ignores in a sample checkout: local settings, the certificates
// a dev server uses and a development database.
const IGNORED: IgnoredFile[] = [
	{ path: ".env", size: 1_204 },
	{ path: ".env.local", size: 386 },
	{ path: ".envrc", size: 92 },
	{ path: "apps/api/.dev.vars", size: 171 },
	{ path: "apps/web/.env.development.local", size: 248 },
	{ path: "db/dev.sqlite3", size: 18_874_368 },
	{ path: "db/seed.sql", size: 186_413_056 },
	{ path: "localhost-key.pem", size: 1_704 },
	{ path: "localhost.pem", size: 1_517 },
];

const IGNORED_SIZES = new Map(IGNORED.map((file) => [file.path, file.size]));

// The steps a folder's clone shows, named the way git's progress names them.
const CLONE_START: CloneState = {
	state: "cloning",
	stage: "counting",
	percent: null,
	stalled: false,
};
const CLONE_STEPS: CloneState[] = [
	...[18, 47, 83].map((percent): CloneState => ({
		state: "cloning",
		stage: "receiving",
		percent,
		stalled: false,
	})),
	{ state: "cloning", stage: "resolving", percent: 64, stalled: false },
];

/** Where downloads land on this Mac. */
const DOWNLOADS = "/Users/me/Downloads/MaxHQ";

const keyOf = (e: Entity) => `${e.entity}:${idOf(e)}`;

// The fleet's entities go out as they are. The generated types don't have
// them yet, so they pass as the entities those types know.
const sendable = (e: Entity) => e as Change extends { value: infer V } ? V : never;

const nameOf = (path: string) => path.split("/").pop() ?? path;

const workspacePath = (e: Extract<Entity, { entity: "workspace" }>) =>
	e.location.type === "folder" ? e.location.path : null;

const escapeXml = (text: string) =>
	text.replace(/[&<>"]/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[c]};`);

/** A picture that names a sample file, standing in for its bytes. */
const samplePicture = (name: string): string =>
	`data:image/svg+xml,${encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#262b35"/><text x="320" y="186" fill="#b8bfcc" font-family="sans-serif" font-size="20" text-anchor="middle">${escapeXml(name)}</text></svg>`
	)}`;

/** How big a sample video says it is. */
const SAMPLE_VIDEO_BYTES = 48 * 1024 * 1024;

const VIDEO = /\.(m4v|mov|mp4|ogv|webm)$/i;

const BUSY = new Set(["busy", "busy_in_subagents"]);

// What maxd counts as working when it's asked to settle an agent.
const WORKING = new Set(["busy", "busy_in_subagents", "waiting", "starting"]);

// The samples whose timeline has a message queued behind what they're doing.
const QUEUED = new Set<AgentId>(["agent-release", "agent-hdr"]);

const SUB_AGENT =
	"only lead agents have a place in the inbox. Settle, snooze or pin the agent that started it";

const OUTSIDE = "this agent runs outside MaxHQ. Continue it in MaxHQ first";

/** A data source over the sample view, with every activity and connection state in it. */
export const mockSource = (options: MockOptions = {}): MockSource => {
	const now = options.now ?? Date.now;
	const stepMs = options.stepMs ?? STEP_MS;
	let base: Entity[] = [
		...withMockLimits(mockEntities(now()), now()),
		...mockLocalEntities(now()),
		...mockStarted(now()),
		...SETTINGS,
		mockPhone(now()),
		...mockAppKeyEntities(now()),
		...mockTools(now()),
		...mockHosts(now()),
		...mockWorkflowRuns(now()),
		...dispatcherEntities(now()),
		{ entity: "terminal", ...sampleSessionTerminal(now()) },
	];
	// The sample tasks publish each device's list as it changes.
	const tasks = mockTasks({
		now,
		changed: () => {
			base = [...base.filter((e) => e.entity !== "device_tasks"), ...taskEntities()];
			commit();
		},
	});
	base = [...base, ...tasks.entities()];
	// A first run has only the tasks made in it.
	const sampled = new Set(
		tasks
			.entities()
			.flatMap((e) => (e.entity === "device_tasks" ? e.tasks.map(({ id }) => id) : []))
	);
	const taskEntities = (): Entity[] =>
		tasks
			.entities()
			.map((e) =>
				e.entity === "device_tasks" && isFirstRun(scenario)
					? { ...e, tasks: e.tasks.filter((task) => !sampled.has(task.id)) }
					: e
			);
	// The sample project notes publish each device's copy as it changes.
	const notes = mockNotes({
		now,
		changed: () => {
			base = [...base.filter((e) => e.entity !== "project_notes"), ...notes.entities()];
			commit();
		},
	});
	base = [...base, ...notes.entities()];
	// The sample PRs, with each agent's links on it the way its device
	// publishes them. A sign-in holds a `github_user` login once its code
	// is "entered".
	const pulls = mockPulls({
		now,
		changed: () => {
			base = withPulls(base);
			commit();
		},
		repoOf: (agent) => repoOf(agent),
		login: () => {
			for (const e of current.values()) {
				if (e.entity === "credential" && e.kind.type === "github_user") return e.kind.login;
			}
			return null;
		},
		signedIn: (device, login) => hold(mockGithubUser(device, login, now())),
		gitlab: {
			signedIn: (device, kind) =>
				hold({
					id: `cred-gitlab-user-${device}-${kind.host}`,
					device,
					kind,
					stored_at: now(),
					problem: null,
				}),
			signedOut: (device, host) => {
				const id = `cred-gitlab-user-${device}-${host.toLowerCase()}`;
				const before = base.length;
				base = base.filter((e) => !(e.entity === "credential" && e.id === id));
				commit();
				return base.length < before;
			},
			gave: (device, kind) =>
				hold({
					id: `cred-gitlab-project-${device}-${kind.host}/${kind.path.toLowerCase()}`,
					device,
					kind,
					stored_at: now(),
					problem: null,
				}),
		},
	});
	const withPulls = (entities: Entity[]): Entity[] =>
		entities.map((e) => {
			const held = e.entity === "agent" ? pulls.linksOf(e.id) : undefined;
			return held ? { ...e, pulls: held } : e;
		});
	base = withPulls(base);
	// The sample test hosts and leases, each its own entity.
	const testHosts = mockTestHosts({
		now,
		changed: () => {
			base = [
				...base.filter((e) => e.entity !== "test_host" && e.entity !== "test_lease"),
				...testHosts.entities(),
			];
			commit();
		},
	});
	base = [...base, ...testHosts.entities()];
	let scenario = options.scenario ?? "connected";
	let scenarioAt = now();
	base = withPlaces(base, scenario, scenarioAt);
	// The sample skills, whose scenarios touch only them.
	const skills = mockSkills({ now, scenario: () => scenario, changed: () => commit() });
	const scenarios = [
		...SCENARIOS,
		CLI_SCENARIO,
		SIGNED_IN,
		...SKILL_SCENARIOS,
		...PLACE_SCENARIOS,
		...FIRST_RUNS,
	];
	// The whole sample, for when a first run is over.
	const everything = base;
	if (isFirstRun(scenario)) base = firstRunEntities(base, scenario, scenarioAt);
	const retrying = new Map<LinkId, LinkState>();
	// The agents whose inbox changes wait for a link that's down, the way
	// the app's outbox keeps them until the device takes them.
	const outbox = new Map<LinkId, Set<AgentId>>();
	const listeners = new Set<(delta: Delta) => void>();
	let ticker: ReturnType<typeof setInterval> | null = null;
	const timelines = createMockTimelines({ now, stream: options.tick !== false });
	// Stop, Let it run and Start now change what the agent and its device
	// report, and Start now sends the message that waited for memory.
	const limits = mockLimitCalls(
		(id) => {
			const found = current.get(`agent:${id}`);
			return found?.entity === "agent" ? found : undefined;
		},
		(id, usage, device) => {
			const record = current.get(`agent:${id}`);
			const workspace =
				record?.entity === "agent"
					? current.get(`workspace:${record.workspace}`)
					: undefined;
			const on = workspace?.entity === "workspace" ? workspace.device : null;
			update((e) => {
				if (e.entity === "agent" && e.id === id) return { ...e, usage };
				if (e.entity === "device" && e.id === on && e.limits)
					return { ...e, limits: device(e.limits) };
				return e;
			});
		}
	);
	// The sample servers in trouble of one agent, changed.
	const troubled = (agent: AgentId, to: (server: McpServer) => McpServer) =>
		update((e) =>
			e.entity === "agent" && e.id === agent && e.mcp
				? {
						...e,
						mcp: {
							servers: e.mcp.servers?.map((server) =>
								mcpInTrouble(server) ? to(server) : server
							),
						},
					}
				: e
		);
	const limitCalls: LimitCalls = {
		...limits,
		restartCli: async (agent) => {
			const result = await limits.restartCli(agent);
			if (result.status === "ok" && result.data.status === "done")
				troubled(agent, (server) => ({ ...server, state: "starting", why: null }));
			return result;
		},
		startNow: async (agent) => {
			if (setups?.skip(agent)) return DONE;
			const result = await limits.startNow(agent);
			if (
				agent === MOCK_WAITING_AGENT &&
				result.status === "ok" &&
				result.data.status === "done"
			)
				timelines.amend(agent, MOCK_MEMORY_MESSAGE, (item) =>
					item.kind === "user_message"
						? { ...item, delivery: "sent", status: "completed", completed_at: now() }
						: item
				);
			return result;
		},
	};
	const runs = mockRunSnapshots(now());
	// The setup commands of agents' worktrees, once there are terminals to run them in.
	let setups: MockSetups | null = null;

	const build = (): Map<string, Entity> => {
		const clis = scenario === CLI_SCENARIO.id;
		const signedIn = scenario === SIGNED_IN.id;
		const first = isFirstRun(scenario);
		const fleet =
			clis || signedIn || first || isSkillScenario(scenario)
				? "connected"
				: fleetScenario(scenario);
		const entities = [
			...base,
			...(first ? [] : skills.entities(scenario)),
			...(clis ? mockCliStates(scenarioAt) : []),
			...(signedIn
				? [mockGithubUser(MAC, MOCK_GITHUB_LOGIN, scenarioAt), ...pulls.waits(MAC)]
				: []),
		];
		const view = applyScenario(entities, fleet, scenarioAt).map((e): Entity => {
			if (e.entity !== "device_link") return e;
			const state = retrying.get(e.id) ?? e.state;
			// A link that comes back takes what waited for it.
			if (state.state === "connected") outbox.delete(e.id);
			return { ...e, state, waiting: [...(outbox.get(e.id) ?? [])].sort() };
		});
		return new Map(view.map((e) => [keyOf(e), e]));
	};

	let current = build();
	let sent = new Map([...current].map(([key, e]) => [key, JSON.stringify(e)]));
	let seq = 1;

	const commit = () => {
		const next = build();
		const changes: Change[] = [];
		for (const [key, e] of next) {
			if (sent.get(key) !== JSON.stringify(e))
				changes.push({ op: "upsert", value: sendable(e) });
		}
		for (const [key, e] of current) {
			if (!next.has(key)) changes.push({ op: "remove", key: entityKey(e) });
		}
		current = next;
		sent = new Map([...next].map(([key, e]) => [key, JSON.stringify(e)]));
		if (changes.length === 0) return;
		seq += 1;
		const delta: Delta = { seq, changes };
		for (const listener of listeners) listener(delta);
		setups?.check();
	};

	const update = (change: (e: Entity) => Entity) => {
		base = base.map(change);
		commit();
	};

	const tick = () =>
		update((e) => {
			if (e.entity !== "agent" || !BUSY.has(e.activity.state)) return e;
			const context = e.context && {
				...e.context,
				used_tokens: Math.min(e.context.used_tokens + 600, e.context.window_tokens - 1000),
			};
			return { ...e, last_activity_at: now(), context };
		});

	const startTicking = () => {
		if (options.tick === false || ticker) return;
		ticker = setInterval(tick, TICK_MS);
	};

	const stopTicking = () => {
		if (ticker) clearInterval(ticker);
		ticker = null;
	};

	const has = (entity: Entity["entity"], id: string) => current.has(`${entity}:${id}`);

	// A login that signs in again clears the logged out failure, as the
	// device's next usage check does.
	const cliLogins = mockCliLogins({
		accountOf: (id) => {
			const e = current.get(`account:${id}`);
			return e?.entity === "account" ? e : undefined;
		},
		signedIn: (id) =>
			update((e) =>
				e.entity === "account" && e.id === id ? { ...e, usage_failure: null } : e
			),
	});

	// Your ~/.ssh/config starts out without MaxHQ's, and the app hasn't asked.
	let include: "ask" | "included" | "declined" = "ask";

	/** Where an editor stands with a workspace over SSH. */
	const sshState = (workspace: WorkspaceId): SshIncludeState => {
		const record = current.get(`workspace:${workspace}`);
		if (record?.entity !== "workspace") throw new Error("This workspace isn't there anymore");
		if (record.location.type !== "container") {
			return { type: "unavailable", reason: "Only a container opens over MaxHQ's SSH" };
		}
		const alias = `${record.location.instance}.1a2b3c4d.maxhq`;
		if (include === "included") return { type: "included", alias };
		if (include === "declined") return { type: "declined", alias, block: mockHostBlock(alias) };
		return { type: "ask", alias, line: `Include "${MOCK_SSH}/config"` };
	};

	/** An agent's GitHub repository as "owner/name", through its workspace's project. */
	const repoOf = (agent: AgentId): string | null => {
		const record = current.get(`agent:${agent}`);
		if (record?.entity !== "agent") return null;
		const workspace = current.get(`workspace:${record.workspace}`);
		if (workspace?.entity !== "workspace" || workspace.project === null) return null;
		const project = current.get(`project:${workspace.project}`);
		if (project?.entity !== "project") return null;
		return project.repo?.replace(/^(https?:\/\/)?github\.com\//, "") ?? null;
	};

	const retry = (id: LinkId) => {
		retrying.set(id, { state: "connecting", step: "dialing", attempt: 1 });
		commit();
		setTimeout(() => {
			retrying.set(id, { state: "connecting", step: "handshake", attempt: 1 });
			commit();
		}, stepMs);
		setTimeout(() => {
			retrying.delete(id);
			if (scenario !== "connected") scenarioAt = now();
			commit();
		}, 2 * stepMs);
	};

	// The link to the device an agent runs on.
	const linkOf = (agent: Agent): DeviceLink | undefined => {
		const workspace = current.get(`workspace:${agent.workspace}`);
		const device = workspace?.entity === "workspace" ? workspace.device : null;
		const link = [...current.values()].find(
			(e) => e.entity === "device_link" && e.device === device
		);
		return link?.entity === "device_link" ? link : undefined;
	};

	// Why maxd would refuse the change, in its words, or null when it wouldn't.
	// An undo that settles or snoozes the agent again meets the same rules.
	const inboxRefusal = (agent: Agent, change: InboxChange, at: Timestamp): string | null => {
		if (agent.parent !== null) return SUB_AGENT;
		const link = linkOf(agent);
		if (link && link.capabilities?.inbox !== true) {
			return `${link.name}'s maxd is too old to settle, snooze or pin its agents. Update it first`;
		}
		if (change.change === "snooze" && change.until <= at) {
			return "pick a time in the future to snooze the agent until";
		}
		const before = inboxOf(agent);
		const after = apply(before, change, at);
		const settles =
			change.change === "settle" ||
			(change.change === "restore" && before.settled === null && after.settled !== null);
		const snoozes =
			change.change === "snooze" ||
			(change.change === "restore" &&
				isSnoozed(after, at) &&
				after.snoozed_until !== before.snoozed_until);
		if (!settles && !snoozes) return null;
		const what = settles ? "settle" : "snooze";
		const activities = [
			agent.activity.state,
			...[...current.values()].flatMap((e) =>
				e.entity === "agent" && e.parent === agent.id ? [e.activity.state] : []
			),
		];
		if (activities.includes("needs_input")) {
			return `the agent needs your input. Answer it before you ${what} it`;
		}
		if (settles && activities.some((state) => WORKING.has(state))) {
			return "the agent is still working. Stop it or let it finish before you settle it";
		}
		if (QUEUED.has(agent.id)) {
			return `a message is waiting for the agent. Take it back or let it go before you ${what} it`;
		}
		return null;
	};

	// Changes each agent's inbox the way maxd does, all in one delta. While
	// the agent's device is away, the change shows and waits for it.
	const setInbox = async (agents: AgentId[], change: InboxChange): Promise<ActionResult[]> => {
		const at = now();
		const changed = new Map<AgentId, Inbox>();
		const results = agents.map((id): ActionResult => {
			const agent = current.get(`agent:${id}`);
			if (agent?.entity !== "agent") return missing(`agent ${id}`);
			const reason = inboxRefusal(agent, change, at);
			if (reason !== null) return refused(reason);
			changed.set(id, apply(inboxOf(agent), change, at));
			const link = linkOf(agent);
			if (link && link.state.state !== "connected") {
				outbox.set(link.id, (outbox.get(link.id) ?? new Set()).add(id));
			}
			return DONE;
		});
		if (changed.size > 0) {
			update((e) => {
				const inbox = e.entity === "agent" ? changed.get(e.id) : undefined;
				return inbox ? { ...e, inbox } : e;
			});
		}
		return results;
	};

	// Deletes a lead agent the way maxd does, with its sub-agents and its
	// prompts. One from your own terminal, or a sub-agent, is refused.
	const deleteAgent = async (id: AgentId, worktree = false): Promise<ActionResult> => {
		dispatcher.wake(id);
		const agent = current.get(`agent:${id}`);
		if (agent?.entity !== "agent") return missing(`agent ${id}`);
		if (agent.control === "observed") return refused(OUTSIDE);
		if (agent.parent !== null) {
			return refused("this is a sub-agent. Delete the agent that started it");
		}
		const tree = worktree ? agent.worktree : null;
		const kept = tree
			? mockKeptReason(agent, current.values(), setups?.worked(id) === true)
			: null;
		base = base.filter(
			(e) =>
				!(e.entity === "agent" && (e.id === id || e.parent === id)) &&
				!(e.entity === "attention" && e.agent === id) &&
				!(e.entity === "dispatcher_chat" && e.agent === id) &&
				!(tree && kept === null && e.entity === "workspace" && e.id === agent.workspace)
		);
		commit();
		return tree && kept !== null
			? { status: "ok", data: { status: "worktree_kept", path: tree.path, reason: kept } }
			: DONE;
	};

	// Names an agent the way maxd does, with a blank name bringing back the
	// title from before.
	const titles = new Map<AgentId, string>();
	const renameAgent = async (id: AgentId, title: string) => {
		const agent = current.get(`agent:${id}`);
		if (agent?.entity !== "agent") return missing(`agent ${id}`);
		const before = titles.get(id) ?? agent.title;
		titles.set(id, before);
		const name = givenName(title);
		update((e) =>
			e.entity === "agent" && e.id === id ? { ...e, title: name === "" ? before : name } : e
		);
		return DONE;
	};

	const defaultMode = (device: DeviceId): PermissionMode => {
		const settings = current.get(`device_settings:${device}`);
		return settings?.entity === "device_settings" ? settings.default_permission : "ask";
	};

	/** Changes one of the settings a device keeps for a project. */
	const changeProject = (
		device: DeviceId,
		project: ProjectId,
		change: Partial<
			Pick<ProjectSettings, "worktrees" | "save_large" | "commands" | "notify" | "routing">
		>
	): ActionResult => {
		const kept = base.find(
			(e) => e.entity === "project_settings" && e.device === device && e.project === project
		);
		const entity: Entity =
			kept?.entity === "project_settings"
				? { ...kept, ...change }
				: {
						entity: "project_settings",
						project,
						device,
						resume_on_restart: true,
						ignored_ports: [],
						git_author: null,
						...change,
					};
		base = [...base.filter((e) => keyOf(e) !== keyOf(entity)), entity];
		commit();
		return DONE;
	};
	const saved = mockSavedFiles();

	/** Where a device's worktrees go, and what a project's get, as the settings have it. */
	const worktreeFolder = (device: DeviceId): string => {
		const settings = current.get(`device_settings:${device}`);
		const kept =
			settings?.entity === "device_settings" ? settings.worktrees?.folder : undefined;
		return kept ?? DEFAULT_WORKTREES_FOLDER;
	};
	const worktreeKit = (from: Entity | undefined): WorktreeKit => {
		const kept = [...current.values()].find(
			(e) =>
				from?.entity === "workspace" &&
				e.entity === "project_settings" &&
				e.project === from.project &&
				e.device === from.device
		);
		const worktrees = kept?.entity === "project_settings" ? kept.worktrees : undefined;
		return { ...DEFAULT_WORKTREE_KIT, ...worktrees };
	};

	const sampleAgent = mockSampleAgent({
		now,
		stepMs,
		play: options.samplePlay ?? "asks",
		entities: () => current.values(),
		change: (edit) => {
			base = edit(base);
			commit();
		},
		timelines,
	});

	// A held agent in the spec's workspace, or in a folder workspace made
	// for it. It starts, then sits idle, since nothing answers its messages.
	let started = 0;
	const startAgent = async (spec: AgentSpec) => {
		const account = current.get(`account:${spec.account}`);
		if (account?.entity !== "account") return missing(`account ${spec.account}`);
		const added: Entity[] = [];
		started += 1;
		let workspace: string;
		if (spec.place.type === "workspace") {
			if (!has("workspace", spec.place.workspace)) {
				return missing(`workspace ${spec.place.workspace}`);
			}
			workspace = spec.place.workspace;
		} else {
			const { path } = spec.place;
			const known = [...current.values()].find(
				(e) =>
					e.entity === "workspace" &&
					e.device === account.device &&
					e.location.type === "folder" &&
					e.location.path === path
			);
			workspace = known ? idOf(known) : `ws-folder-${started}`;
			if (!known) {
				added.push({
					entity: "workspace",
					id: workspace,
					project: null,
					device: account.device,
					location: { type: "folder", path },
				});
			}
		}
		const id = `agent-new-${started}`;
		const at = now();
		// One that asks for a worktree runs in a folder of its own, in the
		// same project.
		const from = [...current.values(), ...added].find(
			(e) => e.entity === "workspace" && e.id === workspace
		);
		const asks = spec.worktree ? mockTrustAsk(spec.worktree, from) : null;
		if (asks) return { status: "ok", data: asks } satisfies ActionResult;
		const kit = worktreeKit(from);
		const tree = spec.worktree
			? mockWorktree(spec.worktree, id, from, worktreeFolder(account.device), kit)
			: null;
		if (tree) {
			added.push(tree.workspace);
			workspace = tree.workspace.id;
		}
		const inContainer = current.get(`workspace:${workspace}`);
		added.push({
			entity: "agent",
			id,
			workspace,
			// maxd names a branch for an agent in a container when you don't.
			branch:
				tree?.branch ??
				spec.branch ??
				(inContainer?.entity === "workspace" && inContainer.managed ? `maxhq/${id}` : null),
			parent: null,
			vendor: spec.vendor,
			account: spec.account,
			model: spec.model,
			permission: {
				requested: spec.permission ?? defaultMode(account.device),
				effective: null,
			},
			session: null,
			vendor_session_id: null,
			control: "held",
			pid: null,
			link: { state: "live" },
			// Cut as maxd cuts one.
			title: spec.title ?? (promptLine(spec.first?.text ?? "", 60) || "New agent"),
			activity: { state: "starting" },
			context: null,
			started_at: at,
			last_activity_at: at,
			...(tree ? { worktree: tree.worktree } : {}),
		});
		base = [...base, ...added];
		commit();
		setTimeout(
			() =>
				update((e) =>
					e.entity === "agent" && e.id === id && e.activity.state === "starting"
						? { ...e, activity: { state: "idle" } }
						: e
				),
			stepMs
		);
		if (tree?.worktree.setup) setups?.run(id, kit.setup!);
		if (tree && spec.first) setups?.hold(id, spec.first);
		if (spec.place.type === "folder")
			sampleAgent.started(id, spec.place.path, spec.first?.text ?? null);
		const result: ActionResult = { status: "ok", data: { status: "started", agent: id } };
		return result;
	};

	// A copy of a lead agent's conversation up to one of its turns, asleep
	// until you write to it.
	const forkAgent = async (agent: AgentId, turn: TurnId) => {
		const from = current.get(`agent:${agent}`);
		if (from?.entity !== "agent") throw new Error("This agent isn't there any more.");
		if (from.parent)
			throw new Error("A sub-agent can't be forked. Fork the agent that started it.");
		if (from.vendor !== "claude" && from.vendor !== "codex") {
			throw new Error(
				"This agent's CLI can't copy a conversation, so it can't be forked yet."
			);
		}
		const id = `agent-new-${started + 1}`;
		if (!timelines.fork(agent, turn, id, from.title)) {
			throw new Error("MaxHQ doesn't have that turn any more. Fork from a newer reply.");
		}
		return addFork(from, id);
	};

	// The agent that has a copy of another's conversation.
	const addFork = (from: Agent, id: AgentId): AgentId => {
		started += 1;
		const at = now();
		base = [
			...base,
			{
				entity: "agent",
				id,
				workspace: from.workspace,
				branch: from.branch ?? null,
				parent: null,
				vendor: from.vendor,
				account: from.account,
				model: from.model,
				effort: from.effort ?? null,
				permission: from.permission,
				session: null,
				vendor_session_id: `session-${id}`,
				control: "held",
				pid: null,
				link: { state: "live" },
				title: `Fork of ${from.title}`,
				activity: { state: "idle" },
				asleep: true,
				context: null,
				started_at: at,
				last_activity_at: at,
				...(from.worktree ? { worktree: { ...from.worktree, setup: null } } : {}),
			},
		];
		commit();
		return id;
	};

	// A lead agent you can take back to a message.
	const toRewind = (id: AgentId) => {
		const agent = current.get(`agent:${id}`);
		if (agent?.entity !== "agent") throw new Error("This agent isn't there any more.");
		if (agent.parent) {
			throw new Error("A sub-agent can't go back. Take back the agent that started it.");
		}
		return agent;
	};

	// What each agent left when you took it back, the last one at the end.
	const left = new Map<
		AgentId,
		{ marker: ItemId; gone: TimelineItem[]; undo: boolean; files: MockRewound | null }[]
	>();

	// An agent whose timeline changed under it goes to sleep.
	const settle = (id: AgentId, items: readonly TimelineItem[]) => {
		timelines.recast(id, items);
		update((e) =>
			e.entity === "agent" && e.id === id
				? { ...e, activity: { state: "idle" }, asleep: true, context: null, session: null }
				: e
		);
	};

	// What going back does, with the files that can go back too.
	const readRewind = async (id: AgentId, turn: TurnId) => {
		const agent = toRewind(id);
		const items = timelines.items(id);
		const plan = mockRewind(agent, items, turn);
		const gone = items.slice(rewindPoint(items, turn));
		const files = mockRewindFiles(agent, gone, (key) => current.get(key));
		return { ...plan, stays: mockEditsLeft(plan.stays, files), files };
	};

	const rewindAgent = async (id: AgentId, turn: TurnId, pick?: RewindPick) => {
		const agent = toRewind(id);
		const items = timelines.items(id);
		const files = pick ? mockRewound(id, (await readRewind(id, turn)).files, pick) : null;
		const back = mockWentBack(items, turn, mockRewind(agent, items, turn), now());
		const marker: TimelineItem =
			files && back.marker.kind === "rewind"
				? {
						...back.marker,
						stays: { ...back.marker.stays, files: files.edits },
						files: files.files,
					}
				: back.marker;
		// The sample with the most files takes a moment to write them, as maxd
		// would, and its line says so until it answers.
		const writes = files !== null && id === MANY_FILES_AGENT && marker.kind === "rewind";
		const { put = 0, waiting = 0 } = files?.files ?? {};
		const writing: TimelineItem =
			writes && files
				? {
						...marker,
						files: { ...files.files, state: "writing", put: 0, waiting: put + waiting },
					}
				: marker;
		// The line comes with the rest of the timeline, as maxd sends it.
		settle(id, [...back.kept, writing]);
		left.set(id, [
			...(left.get(id) ?? []),
			{ marker: marker.id, gone: back.gone, undo: true, files },
		]);
		if (writes && files) {
			const done = files.files;
			await new Promise<void>((resolve) => setTimeout(resolve, 2 * stepMs));
			timelines.amend(id, marker.id, (item) =>
				item.kind === "rewind" ? { ...item, files: done } : item
			);
		}
		return { files: files?.files ?? null };
	};
	const finishRewind = async (id: AgentId) => {
		toRewind(id);
		const last = left.get(id)?.at(-1);
		if (!last?.files || !last.undo) {
			throw new Error("There's nothing to carry on with. The files aren't waiting.");
		}
		const files = mockFinished(last.files.files);
		last.files = { ...last.files, files };
		timelines.amend(id, last.marker, (item) =>
			item.kind === "rewind" ? { ...item, files } : item
		);
		return { files };
	};

	// The conversation an agent left at `marker`, whole.
	const whole = (id: AgentId, marker: ItemId): TimelineItem[] | null => {
		const all = left.get(id) ?? [];
		const at = all.findIndex((one) => one.marker === marker);
		if (at < 0) return null;
		let items = [...timelines.items(id)];
		for (const one of all.slice(at).reverse()) {
			const cut = items.findIndex((item) => item.id === one.marker);
			items = [...items.slice(0, Math.max(cut, 0)), ...one.gone];
		}
		return items;
	};

	const undoRewind = async (id: AgentId, files = true) => {
		toRewind(id);
		const last = left.get(id)?.at(-1);
		if (!last) throw new Error("There's nothing to undo. The agent wasn't taken back.");
		if (!last.undo) {
			throw new Error("A message went to the agent since, so this can't be undone any more.");
		}
		settle(id, whole(id, last.marker) ?? []);
		left.get(id)?.pop();
		const back = files ? last.files : null;
		return { files: back && mockUndone(back.files, back.first) };
	};

	const openRewound = async (id: AgentId, marker: ItemId) => {
		const from = toRewind(id);
		const items = whole(id, marker);
		if (!items) throw new Error("This agent left no conversation there.");
		const made = `agent-new-${started + 1}`;
		timelines.copy(id, items, made, from.title);
		return addFork(from, made);
	};

	// A message ends the undo, and what was left opens as an agent instead.
	const wroteTo = (id: AgentId) => {
		const last = left.get(id)?.at(-1);
		if (!last?.undo) return;
		last.undo = false;
		timelines.amend(id, last.marker, (item) =>
			item.kind === "rewind"
				? { ...item, status: "completed", undo: false, open: item.session !== "summary" }
				: item
		);
	};

	// Moves a held lead agent to another device the way maxd does, through
	// the Mac: a new agent starts there under the same name, the old one
	// stops and settles, and the tasks the Mac keeps that send to it follow.
	// It runs there in the mode you chose, or else the lower of its mode now
	// and that device's default.
	const moveAgent = async (
		device: DeviceId,
		id: AgentId,
		from: DeviceId,
		to: MoveTo,
		stop: boolean,
		work?: MoveWork | null,
		make?: NewPlace | null
	): Promise<ActionResult> => {
		if (make) return making.make(id, from, to, stop, make, work);
		if (device !== MAC) return refused("Only the device that runs the MaxHQ app moves agents.");
		if (from === to.device) return refused("The agent is on that device already.");
		const agent = current.get(`agent:${id}`);
		const workspace = agent?.entity === "agent" && current.get(`workspace:${agent.workspace}`);
		if (agent?.entity !== "agent" || !workspace || workspace.entity !== "workspace") {
			return missing(`agent ${id}`);
		}
		if (workspace.device !== from) return missing(`agent ${id}`);
		if (agent.control !== "held" || agent.parent !== null) {
			return refused("Only an agent MaxHQ runs moves, and a sub-agent moves with its lead.");
		}
		if (agent.moved?.to) return refused("That agent moved already.");
		if (!stop && agent.activity.state === "needs_input") {
			return refused("The agent waits for your answer. Answer it, or stop it and move it.");
		}
		if (!stop && WORKING.has(agent.activity.state)) {
			return refused(
				"The agent is working. Wait for its turn to end, or stop it and move it."
			);
		}
		if (!stop && QUEUED.has(id)) {
			return refused(
				"A message waits for the agent. Take it back or let it go, or stop the agent and move it."
			);
		}
		const account = current.get(`account:${to.account}`);
		if (account?.entity !== "account" || account.device !== to.device) {
			return refused("That account isn't on that device.");
		}
		const result = await startAgent({
			vendor: account.vendor,
			account: account.id,
			place: to.place,
			model: to.model ?? null,
			permission:
				to.mode ??
				narrower(agent.permission?.requested ?? defaultMode(from), defaultMode(to.device)),
			title: agent.title,
			first: null,
			branch: null,
		});
		if (result.status !== "ok" || result.data.status !== "started") return result;
		const moved = result.data.agent;
		const at = now();
		// Stopping it drops its prompts.
		base = base.filter((e) => !(e.entity === "attention" && e.agent === id));
		update((e) => {
			if (e.entity !== "agent") return e;
			if (e.id === id) {
				return {
					...e,
					activity: { state: "paused", reason: "by_you" },
					pid: null,
					inbox: apply(inboxOf(e), { change: "settle" }, at),
					moved: { to: { device: to.device, agent: moved } },
				};
			}
			const back = { device: from, agent: id };
			return e.id === moved ? { ...e, moved: { from: back, work: workGoes(work) } } : e;
		});
		tasks.retarget(MAC, { device: from, agent: id }, { device: to.device, agent: moved });
		return result;
	};

	// What a move would do with the work in the agent's folder: a few
	// commits and files go along, unless the agent waits with nothing done.
	const lookAtMove = async (
		_device: DeviceId,
		id: AgentId,
		_from: DeviceId,
		to: MoveTo
	): Promise<MoveWork> => {
		const agent = current.get(`agent:${id}`);
		const branch = (agent?.entity === "agent" ? agent.branch : null) ?? "fix-login";
		const home = to.device === MAC ? "/Users/sam" : "/home/sam";
		return {
			commits: 2,
			files: 5,
			ignored: 3,
			ignored_names: [".env", "node_modules/", "dist/"],
			bytes: 1_400_000,
			lands: {
				path: `${home}/.maxhq/worktrees/app/${branch.replaceAll("/", "-")}`,
				branch,
			},
		};
	};

	// The dispatcher on the Mac, which plans through the same sample calls.
	const dispatcher = mockDispatcher({
		now,
		get: (key) => current.get(key),
		entities: () => current.values(),
		change: (edit) => {
			base = edit(base);
			commit();
		},
		timelines,
		startAgent,
		saveTask: tasks.calls.saveTask,
		moveAgent,
		writeNote: notes.write,
		staged: (id) => stagedFiles.get(id),
		script: (text) => sampleAgent.dispatch(MAC, text),
		deliver: sampleAgent.message,
		stepMs,
	});

	// Container workspaces, which move through their states a step at a time.
	let made = 0;
	const madeWorkspace = (id: WorkspaceId) => {
		const e = current.get(`workspace:${id}`);
		return e?.entity === "workspace" && e.managed ? e : undefined;
	};
	const setState = (id: WorkspaceId, state: WorkspaceState) =>
		update((e) =>
			e.entity === "workspace" && e.id === id && e.managed
				? { ...e, managed: { ...e.managed, state } }
				: e
		);
	const later = (steps: readonly (() => void)[]) =>
		steps.forEach((step, i) => setTimeout(step, (i + 1) * stepMs));

	// The places moves make, when the agent's project isn't there.
	const making = mockMaking({
		home: MAC,
		get: (key) => current.get(key),
		entities: () => current.values(),
		change: (edit) => {
			base = edit(base);
			commit();
		},
		later,
		refused,
		done: { status: "ok", data: { status: "done" } },
		move: (agent, from, to, stop, work) => moveAgent(MAC, agent, from, to, stop, work),
		work: lookAtMove,
	});

	const createWorkspace = async (spec: WorkspaceSpec) => {
		const project = current.get(`project:${spec.project}`);
		if (project?.entity !== "project") return missing(`project ${spec.project}`);
		const device = current.get(`device:${spec.device}`);
		if (device?.entity !== "device") return missing(`device ${spec.device}`);
		if (!device.workspace_host) return refused(`${device.name} has no Incus`);
		const instance = `mhq-${spec.name ?? project.name.toLowerCase()}`;
		const taken = [...current.values()].some(
			(e) =>
				e.entity === "workspace" &&
				e.location.type === "container" &&
				e.location.instance === instance
		);
		if (taken) return refused(`${instance} already exists`);
		made += 1;
		const id = `ws-made-${made}`;
		const at = now();
		const repo = project.repo?.split("/").pop() ?? project.name;
		const creating = (done: number): WorkspaceState => ({
			state: "creating",
			step: CREATE_STEPS[done] ?? "",
			done,
			of: CREATE_STEPS.length,
		});
		base = [
			...base,
			{
				entity: "workspace",
				id,
				project: spec.project,
				device: spec.device,
				location: { type: "container", instance, path: `/home/agent/work/${repo}` },
				managed: {
					state: creating(0),
					start_at_boot: spec.start_at_boot,
					guest: { state: "installing" },
					egress: { state: "not_run" },
					recipe: 0,
					created_at: at,
				},
			},
		];
		commit();
		later([
			...CREATE_STEPS.slice(1).map((_, i) => () => setState(id, creating(i + 1))),
			() =>
				update((e) =>
					e.entity === "workspace" && e.id === id && e.managed
						? {
								...e,
								managed: {
									...e.managed,
									state: { state: "running" },
									guest: { state: "connected", version: device.maxd_version },
									egress: { state: "passed", at: now() },
									recipe: 1,
								},
							}
						: e
				),
		]);
		const result: ActionResult = { status: "ok", data: { status: "created", workspace: id } };
		return result;
	};

	const startWorkspace = async (id: WorkspaceId) => {
		if (!madeWorkspace(id)) return missing(`workspace ${id}`);
		setState(id, { state: "starting" });
		later([() => setState(id, { state: "running" })]);
		return DONE;
	};

	const stopWorkspace = async (id: WorkspaceId) => {
		if (!madeWorkspace(id)) return missing(`workspace ${id}`);
		setState(id, { state: "stopping" });
		later([() => setState(id, { state: "stopped" })]);
		return DONE;
	};

	// The sample has no unpushed work, so a delete always goes ahead. Its
	// agents go with it.
	const deleteWorkspace = async (id: WorkspaceId) => {
		if (!madeWorkspace(id)) return missing(`workspace ${id}`);
		setState(id, { state: "deleting" });
		later([
			() => {
				base = base.filter(
					(e) =>
						!(e.entity === "workspace" && e.id === id) &&
						!(e.entity === "agent" && e.workspace === id)
				);
				commit();
			},
		]);
		return DONE;
	};

	// Copies of a project. A folder's clone moves through git's steps one at
	// a time. A cancel or retry starts a new round, and the old round's
	// steps lapse.
	let cloned = 0;
	const rounds = new Map<WorkspaceId, number>();
	const nextRound = (id: WorkspaceId) => {
		const round = (rounds.get(id) ?? 0) + 1;
		rounds.set(id, round);
		return round;
	};
	const setClone = (id: WorkspaceId, clone: CloneProgress | null) =>
		update((e) => (e.entity === "workspace" && e.id === id ? { ...e, clone } : e));
	/** What a clone from an address comes to, once it's over. */
	const addressed = new Map<WorkspaceId, () => CloneState | null>();
	const runClone = (id: WorkspaceId) => {
		const round = nextRound(id);
		const step = (state: () => CloneState | null) => () => {
			if (rounds.get(id) !== round) return;
			const now = state();
			setClone(id, now && { state: now });
		};
		setClone(id, { state: CLONE_START });
		const end = addressed.get(id) ?? (() => null);
		later([...CLONE_STEPS.map((state) => step(() => state)), step(end)]);
	};
	const cloneOf = (id: WorkspaceId) => {
		const e = current.get(`workspace:${id}`);
		return e?.entity === "workspace" ? e.clone?.state : undefined;
	};

	// Why a device's maxd can't take part in a copy, or null when it can.
	const copyRefusal = (device: DeviceId): string | null => {
		const link = [...current.values()].find(
			(e) => e.entity === "device_link" && e.device === device
		);
		if (link?.entity !== "device_link") return "This device isn't there anymore";
		return link.capabilities?.copy === true
			? null
			: `${link.name}'s maxd is too old to copy projects. Update it first`;
	};

	const startCopy = async (project: string, target: CopyTarget): Promise<WorkspaceId> => {
		if (target.type === "container") {
			const made = await createWorkspace({
				project,
				device: target.device,
				name: target.name,
				start_at_boot: true,
			});
			if (made.status === "ok" && made.data.status === "created") return made.data.workspace;
			throw new Error(
				made.status === "ok" && made.data.status === "refused"
					? made.data.reason
					: "The device didn't make the workspace"
			);
		}
		const path = `${target.parent}/${target.name}`;
		const taken = [...current.values()].some(
			(e) =>
				e.entity === "workspace" &&
				e.device === target.device &&
				e.location.type === "folder" &&
				e.location.path === path
		);
		if (taken) throw new Error(`${path} is there already`);
		cloned += 1;
		const id = `ws-cloned-${cloned}`;
		base = [
			...base,
			{
				entity: "workspace",
				id,
				project,
				device: target.device,
				location: { type: "folder", path },
			},
		];
		runClone(id);
		return id;
	};

	// Waits until a new workspace can take files, as the app does: a
	// container running with its guest up, or a folder whose clone is done.
	const whenReady = async (id: WorkspaceId) => {
		for (;;) {
			const e = current.get(`workspace:${id}`);
			if (e?.entity !== "workspace") {
				throw new Error("The new workspace went away before it was ready");
			}
			const clone = e.clone?.state;
			if (clone?.state === "failed") throw new Error(clone.reason);
			if (clone?.state === "canceled") throw new Error("The clone was canceled");
			const state = e.managed?.state;
			if (state?.state === "failed") throw new Error(state.reason);
			if (state && !["creating", "starting", "running"].includes(state.state)) {
				throw new Error("The new workspace stopped before it was ready");
			}
			const up =
				!state || (state.state === "running" && e.managed?.guest.state === "connected");
			if (!clone && up) return;
			await new Promise<void>((resolve) => setTimeout(resolve, stepMs));
		}
	};

	// Every chosen file goes in, since the sample's new checkouts hold none
	// of them yet.
	const copyProject: DataSource["copyProject"] = async (from, target, files, onProgress) => {
		const source = current.get(`workspace:${from}`);
		if (source?.entity !== "workspace") throw new Error("This workspace isn't there anymore");
		if (source.project === null) throw new Error("This workspace has no project to copy");
		const refusal = copyRefusal(source.device) ?? copyRefusal(target.device);
		if (refusal !== null) throw new Error(refusal);
		const workspace = await startCopy(source.project, target);
		await whenReady(workspace);
		for (const path of files) onProgress(finished(nameOf(path), IGNORED_SIZES.get(path) ?? 0));
		return { workspace, written: files.length, failed: [] };
	};

	const cancelClone = async (id: WorkspaceId) => {
		const clone = cloneOf(id);
		if (!clone) return missing(`clone ${id}`);
		if (clone.state !== "cloning") return refused("This clone has stopped already");
		nextRound(id);
		setClone(id, { state: { state: "canceled" } });
		return DONE;
	};

	const retryClone = async (id: WorkspaceId) => {
		const clone = cloneOf(id);
		if (!clone) return missing(`clone ${id}`);
		if (clone.state === "cloning") return refused("This clone is still running");
		runClone(id);
		return DONE;
	};

	const removeClone = async (id: WorkspaceId) => {
		const clone = cloneOf(id);
		if (!clone) return missing(`clone ${id}`);
		if (clone.state === "cloning") return refused("Cancel the clone before you remove it");
		rounds.delete(id);
		const project = projectOf(id);
		base = base.filter((e) => !(e.entity === "workspace" && e.id === id));
		// A project only the clone brought goes with it.
		if (
			addressed.delete(id) &&
			!base.some((e) => e.entity === "workspace" && e.project === project)
		)
			base = base.filter((e) => !(e.entity === "project" && e.id === project));
		commit();
		return DONE;
	};

	const projectOf = (id: WorkspaceId): ProjectId | null => {
		const e = current.get(`workspace:${id}`);
		return e?.entity === "workspace" ? e.project : null;
	};

	const makeOwn = (device: DeviceId, project: ProjectId) =>
		update((e) =>
			e.entity === "hidden_projects" && e.device === device && e.own
				? {
						...e,
						own: [
							...e.own.filter((one) => one.project !== project),
							{ project, at: now() },
						],
					}
				: e
		);

	// The sample has no network, so the address alone says how it goes: one
	// with "private" in it needs a sign-in, and one with "missing" isn't there.
	const cloneUrl = async (device: DeviceId, url: string, parent: string, name: string) => {
		if (!has("device", device)) return missing(`device ${device}`);
		const key = remoteKey(url);
		if (key === null) return refused("That isn't an address git can clone from.");
		const path = `${parent.replace(/^~/u, "/Users/me")}/${name}`;
		if (
			[...current.values()].some((e) => e.entity === "workspace" && workspacePath(e) === path)
		)
			return refused("Destination path already exists and is not empty.");
		const known = [...current.values()].find(
			(e) => e.entity === "project" && remoteKey(e.repo) === key
		);
		const project = known ? idOf(known) : `proj-${key}`;
		cloned += 1;
		const id = `ws-cloned-${cloned}`;
		base = [
			...base,
			...(known
				? []
				: [
						{
							entity: "project" as const,
							id: project,
							name: nameOf(key),
							repo: url,
							default_vendor: null,
							default_account: null,
							default_workspace: null,
						},
					]),
			{ entity: "workspace", id, project, device, location: { type: "folder", path } },
		];
		addressed.set(id, () => {
			if (key.includes("private"))
				return {
					state: "failed",
					reason: `fatal: could not read Username for 'https://${key.split("/")[0]}': terminal prompts disabled`,
					why: "sign_in",
				};
			if (key.includes("missing"))
				return {
					state: "failed",
					reason: `remote: Repository not found. fatal: repository '${url}/' not found`,
					why: "not_found",
				};
			makeOwn(device, project);
			return null;
		});
		runClone(id);
		return { status: "ok" as const, data: { status: "created" as const, workspace: id } };
	};

	// Logins and keys a device holds. The sample keeps no secret, the same
	// way a device never shows one.
	const hold = (credential: Credential, account?: Entity) => {
		const replaced = new Set([keyOf({ entity: "credential", ...credential })]);
		if (account) replaced.add(keyOf(account));
		base = [
			...base.filter((e) => !replaced.has(keyOf(e))),
			{ entity: "credential", ...credential },
			...(account ? [account] : []),
		];
		commit();
	};

	const loginAccount = (
		id: AccountId,
		device: DeviceId,
		vendor: Vendor,
		label: string,
		origin: AccountId | null
	): Extract<Entity, { entity: "account" }> => ({
		entity: "account",
		id,
		device,
		vendor,
		label,
		login: LOGIN_OF[vendor],
		origin,
		config_dir:
			vendor === "cursor" || vendor === "acp"
				? CONFIG_OF[vendor]
				: `${CONFIG_OF[vendor]}-${id}`,
		email: null,
		organization: null,
		plan: null,
		models: [],
		usage: null,
		usage_failure: null,
	});

	const storeClaudeToken = async (devices: DeviceId[], origin: AccountId, label: string) => {
		if (!has("account", origin)) return devices.map(() => missing(`account ${origin}`));
		return devices.map((device) => {
			if (!has("device", device)) return missing(`device ${device}`);
			// As maxd does, a device that doesn't take setup-tokens refuses one.
			const settings = current.get(`device_settings:${device}`);
			if (settings?.entity === "device_settings" && settings.claude_setup_token === false) {
				return refused(
					"This device doesn't take Claude setup-tokens. Turn them on in its settings first."
				);
			}
			const account = `acct-token-${device}-${origin}`;
			hold(
				{
					id: `cred-token-${device}-${origin}`,
					device,
					kind: { type: "claude_token", origin, account, label },
					stored_at: now(),
					problem: null,
				},
				loginAccount(account, device, "claude", label, origin)
			);
			return DONE;
		});
	};

	// One key on each device, so a second replaces the first.
	const storeCursorKey = async (devices: DeviceId[], label: string) =>
		devices.map((device) => {
			if (!has("device", device)) return missing(`device ${device}`);
			const account = `acct-cursor-${device}`;
			const name = label.trim() || "API key";
			// maxd asks Cursor whose the key is. Here it's the Mac login's.
			const mac = [...current.values()].find(
				(e) => e.entity === "account" && e.vendor === "cursor" && e.device === MAC
			);
			hold(
				{
					id: `cred-cursor-${device}`,
					device,
					kind: { type: "cursor_key", account, label: name },
					stored_at: now(),
					problem: null,
				},
				{
					...loginAccount(account, device, "cursor", name, null),
					email: mac?.entity === "account" ? mac.email : null,
				}
			);
			return DONE;
		});

	const signInChatGpt = async (device: DeviceId) => {
		if (!has("device", device)) return missing(`device ${device}`);
		const origin = [...current.values()].find(
			(e) => e.entity === "account" && e.vendor === "codex" && e.device === MAC
		);
		const account = `acct-chatgpt-${device}`;
		hold(
			{
				id: `cred-chatgpt-${device}`,
				device,
				kind: { type: "chat_gpt", account, email: null },
				stored_at: now(),
				problem: null,
			},
			loginAccount(account, device, "codex", "Codex", origin ? idOf(origin) : null)
		);
		return DONE;
	};

	// A local ACP agent shows as one account named after it. The sample
	// can't run a program, so a save finds it with nothing beyond the basics
	// unless the agent had more before. Values aren't kept anywhere.
	const setAcpAgent = async (device: DeviceId, agent: AcpAgent) => {
		if (!has("device", device)) return missing(`device ${device}`);
		const account = `acct-${agent.id}`;
		const before = current.get(`account:${account}`);
		const acp = before?.entity === "account" ? before.acp : null;
		base = [
			...base.filter(
				(e) =>
					!(e.entity === "acp_agent" && e.id === agent.id) &&
					!(e.entity === "account" && e.id === account)
			),
			{ entity: "acp_agent", ...agent, device, problem: null },
			{
				...loginAccount(account, device, "acp", agent.name, null),
				acp: acp ?? { images: false, load: false, plan: false, auth: [] },
			},
		];
		commit();
		return DONE;
	};

	const deleteAcpAgent = async (device: DeviceId, id: AcpAgentId) => {
		const held = current.get(`acp_agent:${id}`);
		if (held?.entity !== "acp_agent" || held.device !== device) {
			return missing(`ACP agent ${id}`);
		}
		const account = `acct-${id}`;
		const running = base.some(
			(e) => e.entity === "agent" && e.account === account && e.activity.state !== "error"
		);
		if (running) return refused(`Agents of ${held.name} are still running. Stop them first.`);
		base = base.filter(
			(e) =>
				!(e.entity === "acp_agent" && e.id === id) &&
				!(e.entity === "account" && e.id === account)
		);
		commit();
		return DONE;
	};

	const setGithubApp = async (devices: DeviceId[], appId: number) =>
		devices.map((device) => {
			if (!has("device", device)) return missing(`device ${device}`);
			hold({
				id: `cred-github-${device}`,
				device,
				kind: {
					type: "github_app",
					app_id: appId,
					slug: null,
					key_sha256: "4f".repeat(32),
					repos: [],
				},
				stored_at: now(),
				problem: null,
			});
			return DONE;
		});

	const setApnsKey = async (devices: DeviceId[], keyId: string, teamId: string) =>
		devices.map((device) => {
			if (!has("device", device)) return missing(`device ${device}`);
			hold({
				id: `cred-apns-${device}`,
				device,
				kind: { type: "apns", key_id: keyId.trim(), team_id: teamId.trim() },
				stored_at: now(),
				problem: null,
			});
			return DONE;
		});

	// The mock reads no file, so every key is the same example project's.
	const setFcmKey = async (devices: DeviceId[]) =>
		devices.map((device) => {
			if (!has("device", device)) return missing(`device ${device}`);
			hold({
				id: `cred-fcm-${device}`,
				device,
				kind: {
					type: "fcm",
					project_id: "maxhq-example",
					client_email: "firebase-adminsdk@maxhq-example.iam.example.com",
				},
				stored_at: now(),
				problem: null,
			});
			return DONE;
		});

	// The sample's GitHub never changes, so a check finds what the App
	// already reaches.
	const checkGithubApp = async (device: DeviceId) => {
		if (!has("device", device)) return missing(`device ${device}`);
		const held = base.some(
			(e) => e.entity === "credential" && e.device === device && e.kind.type === "github_app"
		);
		return held
			? DONE
			: refused("This device doesn't hold a GitHub App, so there's nothing to check");
	};

	// Forgetting a token or sign-in also drops the account it gave.
	const forgetCredential = async (device: DeviceId, id: string) => {
		const held = current.get(`credential:${id}`);
		if (held?.entity !== "credential" || held.device !== device) {
			return missing(`credential ${id}`);
		}
		const account = "account" in held.kind ? held.kind.account : null;
		base = base.filter(
			(e) =>
				!(e.entity === "credential" && e.id === id) &&
				!(e.entity === "account" && e.id === account)
		);
		commit();
		// A device signs out of ChatGPT by revoking the session first.
		return held.kind.type === "chat_gpt"
			? ({ status: "ok", data: { status: "signed_out", revoked: true } } as const)
			: DONE;
	};

	// Transfers finish at once, so each reports its end and nothing before.
	const finished = (file: string, bytes: number): TransferProgress => ({
		transfer: randomId(),
		sent: bytes,
		total: bytes,
		file,
		state: "done",
	});

	let forwards = 0;

	const mock: MockControls = {
		scenarios,
		scenario: () => scenario,
		setScenario: (id) => {
			if (!scenarios.some((s) => s.id === id)) return;
			scenarioAt = now();
			// A first run leaves most of the sample out, until another scenario takes over.
			base = withPlaces(isFirstRun(scenario) ? everything : base, id, scenarioAt);
			if (isFirstRun(id)) base = firstRunEntities(everything, id, scenarioAt);
			scenario = id;
			commit();
		},
	};

	const fleet: FleetContext = {
		now,
		entities: () => current.values(),
		change: (edit) => {
			base = edit(base);
			commit();
		},
		stepMs,
	};
	// A message you send tells the sessions, so their open cards close.
	const { sealSessions, ...terminalCalls } = mockTerminals(fleet, timelines);
	setups = mockSetups({
		agentOf: (id) => {
			const e = current.get(`agent:${id}`);
			return e?.entity === "agent" ? e : undefined;
		},
		entities: () => current.values(),
		mark: (id, setup) =>
			update((e) =>
				e.entity === "agent" && e.id === id && e.worktree
					? { ...e, worktree: { ...e.worktree, setup } }
					: e
			),
		terminals: terminalCalls,
		timelines,
	});
	return {
		kind: "mock",
		mock,
		snapshot: async () => ({ seq, entities: [...current.values()].map(sendable) }),
		subscribe: async (onDelta) => {
			listeners.add(onDelta);
			startTicking();
			return () => {
				listeners.delete(onDelta);
				if (listeners.size === 0) stopTicking();
			};
		},
		onFocusAgent: async () => () => {},
		appInfo: options.appInfo ?? (async () => null),
		markSeen: async (agent) => {
			if (!has("agent", agent)) return notFound(`agent ${agent}`);
			update((e) =>
				e.entity === "agent" && e.id === agent && e.activity.state === "done_unread"
					? { ...e, activity: { state: "idle" } }
					: e
			);
			return OK;
		},
		refreshUsage: async (account) => {
			if (account !== null && !has("account", account)) return notFound(`account ${account}`);
			const at = now();
			update((e) =>
				e.entity === "account" && e.usage && (account === null || e.id === account)
					? { ...e, usage: { ...e.usage, checked_at: at } }
					: e
			);
			return OK;
		},
		refreshLinks: async (link) => {
			if (link !== null && !has("device_link", link)) return notFound(`device ${link}`);
			for (const e of current.values()) {
				if (e.entity !== "device_link" || e.route.type !== "ssh") continue;
				if (link === null || e.id === link) retry(e.id);
			}
			return OK;
		},
		setShown: async () => {},
		openTimeline: async (agent, onUpdate) => timelines.open(agent, onUpdate),
		loadOlder: async (agent, before) => timelines.older(agent, before),
		// Each open starts with the run's snapshot as a reset, as `maxd` sends it.
		openWorkflow: async (run, onUpdate) => {
			const snapshot = runs.get(runName(run));
			if (!snapshot) throw new Error(`No run ${runName(run)}`);
			let open = true;
			void Promise.resolve().then(() => {
				if (open) onUpdate({ kind: "reset", run: snapshot });
			});
			return () => {
				open = false;
			};
		},
		nodeDetail: async (run, node) => {
			const snapshot = runs.get(runName(run));
			const lists = snapshot ? mockNodeDetail(snapshot, node) : [];
			if (lists.length === 0) {
				return { status: "error", error: { kind: "not_found", what: `node ${node}` } };
			}
			return { status: "ok", data: { lists } };
		},
		startAgent,
		sendInput: async (agent, input) => {
			// A message closes the cards of commands you ran before it.
			sealSessions(agent, input);
			wroteTo(agent);
			if (current.has(`agent:${agent}`)) setups?.hold(agent, input);
			return DONE;
		},
		findPaths: async (_agent, query) => findMockPaths(query),
		checkFiles: async (_agent, paths) => checkMockFiles(paths),
		readChanges: async (agent, ask) =>
			sampleAgent.changes(agent, ask) ??
			readMockChanges(ask, agent, leftAfterRuns(current.values(), agent)),
		// A moment to think, as a model takes.
		writeDraft: (_account, ask) =>
			new Promise((done) => setTimeout(() => done(mockDraft(ask)), 1200)),
		forkAgent,
		readRewind,
		rewindAgent,
		finishRewind,
		undoRewind,
		openRewound,
		findGitItems: async (agent, query, repo) =>
			findMockGitItems(repo ?? repoOf(agent), query, now()),
		cancelQueued: done,
		interrupt: done,
		setPermission: done,
		setModel: done,
		setEffort: done,
		switchAgent: async (id, ask) => {
			const account = (of: AccountId) => {
				const found = current.get(`account:${of}`);
				return found?.entity === "account" ? found : undefined;
			};
			update((e) =>
				e.entity === "agent" && e.id === id ? { ...e, ...mockSwitched(e, ask, account) } : e
			);
			return DONE;
		},
		stopAgent: async (agent) => {
			sampleAgent.stop(agent);
			return DONE;
		},
		...limitCalls,
		dismissMcp: async (agent) => {
			troubled(agent, (server) => ({ ...server, dismissed: true }));
			return DONE;
		},
		deleteAgent,
		moveAgent,
		lookAtMove,
		lookAtMake: making.lookAtMake,
		stopMaking: making.stopMaking,
		renameAgent,
		setInbox,
		continueHere: done,
		// An agent from a terminal continues here, so its own messages can be
		// edited from, as maxd's would once the CLI hands over.
		takeOver: async (id, mode) => {
			if (mode !== "cancel")
				update((e) =>
					e.entity === "agent" && e.id === id && e.control === "observed"
						? { ...e, control: "held" }
						: e
				);
			return DONE;
		},
		excerptAgent: async (agent) => {
			const found = current.get(`agent:${agent}`);
			const title = found?.entity === "agent" ? found.title : agent;
			return { name: "agent.md", text: `# Agent: ${title}\n`, messages: 0, omitted: 0 };
		},
		findInTimeline: async (agent, query, at) => timelines.find(agent, query, at),
		searchConversations: async (device, query) =>
			searchMockConversations(
				[...current.values()].flatMap((found) => {
					if (found.entity !== "agent" || found.parent !== null) return [];
					const place = current.get(`workspace:${found.workspace}`);
					return place?.entity === "workspace" && place.device === device
						? [{ agent: found.id, items: timelines.items(found.id) }]
						: [];
				}),
				query
			),
		answer: async (event, value) =>
			sampleAgent.answer(event, value) ?? dispatcher.answer(event, value) ?? DONE,
		// Later and Wait for me change the action's clock, as its device does.
		actionLater: async (event, change) => {
			const found = current.get(`attention:${event}`);
			if (found?.entity !== "attention" || !found.action)
				return refused("This device has no such action.");
			const at = now();
			if (change.change === "later" && change.until <= at)
				return refused("Pick a time in the future.");
			update((e) => {
				if (e.entity !== "attention" || e.id !== event || !e.action) return e;
				const { ask, clock } = e.action;
				switch (change.change) {
					case "later":
						return {
							...e,
							action: { ...e.action, clock: { ...clock, later_until: change.until } },
						};
					case "back":
						return {
							...e,
							action: { ...e.action, clock: { ...clock, later_until: null } },
						};
					case "wait_for_me":
						return {
							...e,
							action: {
								...e.action,
								ask: { ...ask, need: "required" },
								clock: { ...clock, fallback_at: null },
							},
						};
				}
			});
			return DONE;
		},
		stageAttachments: async (_device, paths) =>
			paths.map((path) => staged(path.split("/").pop() ?? path, mimeOf(path), 0)),
		stageFound: async (_agent, paths) =>
			paths.map((path) => staged(path.split("/").pop() ?? path, mimeOf(path), 0)),
		stagePasted: async (_device, name, mime, bytes) => staged(name, mime, bytes.byteLength),
		setDeviceSettings: async (settings) => {
			if (!has("device", settings.device)) return missing(`device ${settings.device}`);
			const before = current.get(`device_settings:${settings.device}`);
			const entity: Entity = {
				entity: "device_settings",
				...settings,
				...savedCliUpdates(
					before?.entity === "device_settings" ? before : undefined,
					settings
				),
			};
			base = [...base.filter((e) => keyOf(e) !== keyOf(entity)), entity];
			testHosts.place(settings.device, settings.test_hosts?.kinds ?? []);
			const access = mockNetworkAccess(settings.device, settings.network);
			base = [...base.filter((e) => keyOf(e) !== keyOf(access)), access];
			// The Mac's switch is what shows Cursor's month, as maxd's check would.
			if (settings.device === MAC) {
				const usage = settings.cursor_usage ? cursorMonth(now()) : null;
				base = base.map((e) =>
					e.entity === "account" && e.id === CURSOR ? { ...e, usage } : e
				);
			}
			commit();
			return DONE;
		},
		createWorkspace,
		startWorkspace,
		stopWorkspace,
		deleteWorkspace,
		listIgnoredFiles: async (workspace) => {
			if (!has("workspace", workspace)) throw new Error("This workspace isn't there anymore");
			return { files: IGNORED, truncated: false };
		},
		copyProject,
		cancelClone,
		retryClone,
		removeClone,
		sshInclude: async (workspace) => sshState(workspace),
		setupSshInclude: async (workspace, add) => {
			if (sshState(workspace).type !== "unavailable") include = add ? "included" : "declined";
			return sshState(workspace);
		},
		// Both editors are on this Mac, the way the user has them.
		listEditors: async () => ({ available: MOCK_EDITORS, known: MOCK_EDITORS }),
		openInEditor: async (_editor, workspace) =>
			has("workspace", workspace) ? OK : notFound(`workspace ${workspace}`),
		setProjectSettings: async (settings) => {
			if (!has("device", settings.device)) return missing(`device ${settings.device}`);
			if (!has("project", settings.project)) return missing(`project ${settings.project}`);
			const entity: Entity = { entity: "project_settings", ...settings };
			base = [...base.filter((e) => keyOf(e) !== keyOf(entity)), entity];
			commit();
			return DONE;
		},
		setProjectWorktrees: async (device, project, worktrees) => {
			if (!has("device", device)) return missing(`device ${device}`);
			if (!has("project", project)) return missing(`project ${project}`);
			return changeProject(device, project, { worktrees });
		},
		setProjectSaving: async (device, project, large) => {
			if (!has("device", device)) return missing(`device ${device}`);
			if (!has("project", project)) return missing(`project ${project}`);
			return changeProject(device, project, { save_large: large });
		},
		setProjectCommands: async (device, project, commands) => {
			if (!has("device", device)) return missing(`device ${device}`);
			if (!has("project", project)) return missing(`project ${project}`);
			return changeProject(device, project, { commands: [...commands] });
		},
		findProjectCommands: async (device) =>
			has("device", device)
				? { status: "ok", data: { status: "commands_found", found: MOCK_FOUND } }
				: missing(`device ${device}`),
		setProjectNotify: async (device, project, level) => {
			if (!has("device", device)) return missing(`device ${device}`);
			if (!has("project", project)) return missing(`project ${project}`);
			return changeProject(device, project, { notify: level });
		},
		setProjectRouting: async (device, project, steps) => {
			if (!has("device", device)) return missing(`device ${device}`);
			if (!has("project", project)) return missing(`project ${project}`);
			return changeProject(device, project, { routing: steps === null ? null : [...steps] });
		},
		readSavedFiles: async (device) =>
			has("device", device)
				? { status: "ok", data: { status: "saved_files", space: saved.of(device) } }
				: missing(`device ${device}`),
		deleteSavedFiles: async (device) => {
			if (!has("device", device)) return missing(`device ${device}`);
			saved.remove(device);
			return DONE;
		},
		// A hide goes on the Mac's list, and a show takes the project off every list.
		setProjectHidden: async (project, hidden) => {
			if (!has("project", project)) return missing(`project ${project}`);
			update((e) => {
				if (e.entity !== "hidden_projects") return e;
				const rest = e.projects.filter((p) => p !== project);
				if (!hidden) return { ...e, projects: rest };
				return e.device === MAC ? { ...e, projects: [...rest, project] } : e;
			});
			return DONE;
		},
		// Yours goes on the list of a device that holds it, and out of every one.
		setProjectOwn: async (project, own) => {
			if (!has("project", project)) return missing(`project ${project}`);
			const held = [...current.values()].find(
				(e) => e.entity === "workspace" && e.project === project
			);
			const keeper = held?.entity === "workspace" ? held.device : MAC;
			update((e) => {
				if (e.entity !== "hidden_projects" || !e.own) return e;
				const rest = e.own.filter((one) => one.project !== project);
				if (!own) return { ...e, own: rest };
				return {
					...e,
					projects: e.projects.filter((p) => p !== project),
					own: e.device === keeper ? [...rest, { project, at: now() }] : rest,
				};
			});
			return DONE;
		},
		addProjectFolder: async (device, path) => {
			if (!has("device", device)) return missing(`device ${device}`);
			const known = [...current.values()].find(
				(e) =>
					e.entity === "workspace" &&
					e.device === device &&
					e.location.type === "folder" &&
					e.location.path === path
			);
			const workspace = known ? idOf(known) : `ws-added-${path}`;
			const project =
				known?.entity === "workspace" && known.project ? known.project : `proj-${path}`;
			if (!has("project", project)) {
				base = [
					...base,
					{
						entity: "project",
						id: project,
						name: nameOf(path),
						repo: null,
						default_vendor: null,
						default_account: null,
						default_workspace: null,
					},
					{
						entity: "workspace",
						id: workspace,
						project,
						device,
						location: { type: "folder", path },
					},
				];
			}
			makeOwn(device, project);
			return { status: "ok", data: { status: "created", workspace } };
		},
		cloneUrl,
		// The list goes once its last rule and kind of file do, the way maxd drops it.
		removeCommandRule: async (device, project, rule) => {
			if (!has("device", device)) return missing(`device ${device}`);
			const same = (r: CommandRule) => r.command === rule.command && r.exact === rule.exact;
			base = base.flatMap((e) => {
				if (e.entity !== "command_rules" || e.project !== project || e.device !== device)
					return [e];
				const rules = e.rules.filter((r) => !same(r));
				return rules.length === 0 && !e.edits?.length ? [] : [{ ...e, rules }];
			});
			commit();
			return DONE;
		},
		removeAllowedEdit: async (device, project, kind) => {
			if (!has("device", device)) return missing(`device ${device}`);
			base = base.flatMap((e) => {
				if (e.entity !== "command_rules" || e.project !== project || e.device !== device)
					return [e];
				const edits = (e.edits ?? []).filter((k) => k !== kind);
				return e.rules.length === 0 && edits.length === 0 ? [] : [{ ...e, edits }];
			});
			commit();
			return DONE;
		},
		// The user's own global git identity, as the app reads it on their Mac.
		gitIdentity: async () => ({
			name: "Max Boksem",
			email: "12345678+example-user@users.noreply.github.com",
		}),
		windDown: async (device, windowSecs) => {
			if (!has("device", device)) return missing(`device ${device}`);
			const until = now() + windowSecs * 1000;
			update((e) =>
				e.entity === "device" && e.id === device ? { ...e, winding_down_until: until } : e
			);
			return DONE;
		},
		// The service manager restarts maxd, and the link comes back through
		// the same steps a retry shows.
		restartMaxd: async (link) => {
			if (!has("device_link", link)) return notFound(`device ${link}`);
			retry(link);
			return OK;
		},
		renameDevice: async (link, name) => {
			if (!has("device_link", link)) return notFound(`device ${link}`);
			update((e) => (e.entity === "device_link" && e.id === link ? { ...e, name } : e));
			return OK;
		},
		// The app forgets the device, and its link leaves the view. This Mac stays.
		removeDevice: async (link) => {
			const e = current.get(`device_link:${link}`);
			if (e?.entity !== "device_link" || e.route.type === "local") {
				return notFound(`device ${link}`);
			}
			base = base.filter((x) => !(x.entity === "device_link" && x.id === link));
			commit();
			return OK;
		},
		// This Mac's link comes back through the same steps a retry shows.
		startLocalMaxd: async () => {
			for (const e of current.values()) {
				if (e.entity === "device_link" && e.route.type === "local") retry(e.id);
			}
			return OK;
		},
		uninstallLocalMaxd: async () => OK,
		storeClaudeToken,
		storeCursorKey,
		signInChatGpt,
		setGithubApp,
		checkGithubApp,
		setApnsKey,
		setFcmKey,
		forgetCredential,
		setAcpAgent,
		deleteAcpAgent,
		upload: async (_device, _target, paths, onProgress) =>
			paths.map((path) => {
				onProgress(finished(nameOf(path), 0));
				return staged(nameOf(path), mimeOf(path), 0);
			}),
		uploadPasted: async (_device, _target, name, mime, bytes, onProgress) => {
			onProgress(finished(name, bytes.byteLength));
			return staged(name, mime, bytes.byteLength);
		},
		attachFromAgent: async (_device, _target, from, path, onProgress) => {
			if (!has("agent", from))
				return { status: "error", error: { kind: "not_found", what: `agent ${from}` } };
			onProgress(finished(nameOf(path), 0));
			return staged(nameOf(path), mimeOf(path), 0);
		},
		cancelTransfer: async () => {},
		download: async (agent, path, onProgress) => {
			if (!has("agent", agent))
				return { status: "error", error: { kind: "not_found", what: `agent ${agent}` } };
			onProgress(finished(nameOf(path), 0));
			return {
				status: "ok",
				data: { path: `${DOWNLOADS}/${nameOf(path)}`, skipped_links: [] },
			};
		},
		media: async (agent, path, limit, anyway, onProgress) => {
			if (!has("agent", agent))
				return { status: "error", error: { kind: "not_found", what: `agent ${agent}` } };
			if (path === OUTSIDE_SAMPLE && !anyway) {
				return {
					status: "ok",
					data: {
						kind: "refused",
						outside: true,
						message: "the path is outside the agent's folders",
					},
				};
			}
			if (VIDEO.test(path)) {
				if (limit < SAMPLE_VIDEO_BYTES)
					return { status: "ok", data: { kind: "too_large", size: SAMPLE_VIDEO_BYTES } };
				return {
					status: "error",
					error: { kind: "failed", message: "The sample data has no videos to play." },
				};
			}
			const sample = sampleFile(path);
			const url = sample?.url ?? samplePicture(nameOf(path));
			const size = sample?.size ?? url.length;
			if (size > limit) return { status: "ok", data: { kind: "too_large", size } };
			onProgress(finished(nameOf(path), size));
			return { status: "ok", data: { kind: "cached", url, size } };
		},
		openForward: async (port) => {
			const listening = current.get(`listening_port:${port}`);
			if (listening?.entity !== "listening_port") {
				return { status: "error", error: { kind: "not_found", what: `port ${port}` } };
			}
			forwards += 1;
			const forward = `fwd-${forwards}`;
			base = [
				...base,
				{
					entity: "forward",
					id: forward,
					port,
					client: "client-mock",
					local_port: listening.port,
					opened_at: now(),
				},
			];
			commit();
			return { status: "ok", data: { forward, local_port: listening.port } };
		},
		closeForward: async (forward) => {
			base = base.filter((e) => !(e.entity === "forward" && e.id === forward));
			commit();
		},
		openLocalhost: async () => {},
		...mockProcesses(now, (agent) => {
			const record = current.get(`agent:${agent}`);
			return record?.entity === "agent" ? record : undefined;
		}),
		...mockFleet(fleet),
		...mockClaims(fleet),
		...terminalCalls,
		...mockFolders(),
		files: mockEditor({ now, live: options.tick !== false }).files,
		...mockNotices(now),
		...mockCursorRules(),
		...mockCleanUp(now),
		...mockUsageDays(),
		...mockCounting(now, options.counting),
		// The sample data holds no run that waits, so any answer finds it gone.
		answerRunGate: async () => ({
			status: "ok",
			data: { status: "run_gate_answered", outcome: "gone" },
		}),
		dismissRunGate: async (gate, dismissed) => {
			update((e) => (e.entity === "run_gate" && e.id === gate ? { ...e, dismissed } : e));
			return DONE;
		},
		...mockResetCredits({
			get: (id) => {
				const e = current.get(`account:${id}`);
				return e?.entity === "account" ? e : undefined;
			},
			set: (account) =>
				update((e) =>
					e.entity === "account" && e.id === account.id
						? { entity: "account", ...account }
						: e
				),
		}),
		...mockHostCalls(fleet),
		...mockLocalModels(fleet),
		...mockAgents(now, {
			grants: () => base.flatMap((e) => (e.entity === "agent_controls" ? e.grants : [])),
			// A device's list keeps where its agents may move without asking.
			set: (controls) => {
				const kept = base.filter((e) => e.entity === "agent_controls");
				const devices = new Set([...kept, ...controls].map((list) => list.device));
				base = [
					...base.filter((e) => e.entity !== "agent_controls"),
					...[...devices].map((device) => ({
						entity: "agent_controls" as const,
						device,
						grants: controls.find((list) => list.device === device)?.grants ?? [],
						moves: kept.find((list) => list.device === device)?.moves ?? [],
					})),
				];
				commit();
			},
			dropMove: (agent, to) =>
				update((e) =>
					e.entity === "agent_controls"
						? {
								...e,
								moves: (e.moves ?? []).filter(
									(right) => right.agent.agent !== agent.agent || right.to !== to
								),
							}
						: e
				),
		}),
		...mockLinks(),
		...mockAppKeys(now, {
			keys: () => base.filter((e) => e.entity === "app_key"),
			set: (keys) => {
				base = [...base.filter((e) => e.entity !== "app_key"), ...keys];
				commit();
			},
		}),
		...mockPhones(now, (device) => {
			const access = current.get(`network_access:${device}`);
			return access?.entity === "network_access" && networkReady(access);
		}),
		removePhone: async (phone) => {
			base = base.filter((e) => !(e.entity === "phone" && e.id === phone));
			commit();
			return { status: "ok", data: null };
		},
		setPhoneEverything: async (phone, everything) => {
			if (!base.some((e) => e.entity === "phone" && e.id === phone)) {
				return { status: "error", error: { kind: "not_found", what: `phone ${phone}` } };
			}
			base = base.map((e) =>
				e.entity === "phone" && e.id === phone ? { ...e, everything } : e
			);
			commit();
			return { status: "ok", data: [] };
		},
		// The phone signs in once it's open, so nothing shows here yet.
		renewPhoneCodes: async (phone) =>
			base.some((e) => e.entity === "phone" && e.id === phone)
				? { status: "ok", data: [] }
				: { status: "error", error: { kind: "not_found", what: `phone ${phone}` } },
		revokePhoneSession: async (session) => {
			if (!has("phone_session", session)) return missing(`phone session ${session}`);
			base = base.filter((e) => !(e.entity === "phone_session" && e.id === session));
			commit();
			return DONE;
		},
		// Either answer closes the card, as the device does.
		answerAdmission: async (admission) => {
			if (!has("admission", admission)) return missing("That card");
			base = base.filter((e) => !(e.entity === "admission" && e.id === admission));
			commit();
			return DONE;
		},
		...tasks.calls,
		...notes.calls,
		...dispatcher.calls,
		...pulls.calls,
		...cliLogins.calls,
		...testHosts.calls,
		...skills.calls,
	};
};
