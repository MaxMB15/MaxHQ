// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The requests each backend source sends, as tables a platform's tests run
// over its own transport: each call, and the one request it should send.

import type {
	AcpAgent,
	AgentSpec,
	AttentionAnswer,
	DeviceSettings,
	InlineRef,
	MoveTo,
	MoveWork,
	NewPlace,
	Limits,
	Permission,
	ProjectSettings,
	ProposalSeen,
	Request,
	SkillLock,
	SourceKind,
	Task,
	TimelineUpdate,
	ToolKind,
	ToolPlace,
	UserInput,
	WorkspaceSpec,
} from "../bindings";
import type { DataSource } from "../data/source";

export const OK = { status: "ok", data: null } as const;
export const DONE = { status: "ok", data: { status: "done" } } as const;

/** The backend's response to a request of `kind`, with `value` if it has one. */
export const answered = (kind: Request["kind"], value?: unknown) => ({
	status: "ok",
	data: value === undefined ? { kind } : { kind, value },
});

export const SPEC: AgentSpec = {
	vendor: "claude",
	account: "account-1",
	place: { type: "folder", path: "/home/dev/code" },
	model: null,
	permission: null,
	title: null,
	first: null,
	branch: null,
};

const MOVE_TO: MoveTo = {
	device: "device-3",
	account: "account-1",
	model: null,
	place: { type: "workspace", workspace: "workspace-1" },
};

const MOVE_WORK: MoveWork = { commits: 1, files: 2, ignored: 0, bytes: 1200 };
const NEW_PLACE: NewPlace = {
	workspace: "workspace-1",
	kind: { kind: "checkout", folder: "/code/app" },
	code: { from: "device" },
	bytes: 1,
	sized: true,
};

export const INPUT: UserInput = { text: "hello", attachments: [] };
export const ANSWER: AttentionAnswer = { type: "option", id: "allow" };
export const AGENT_PILL: InlineRef = {
	type: "agent",
	agent: "agent-2",
	title: "Release notes",
	vendor: "claude",
	device: "device-1",
	excerpt: null,
};
export const SETTINGS: DeviceSettings = {
	device: "device-1",
	default_permission: "ask",
	workspace_network: null,
	workspace_pool: null,
};
export const HOST: ToolPlace = { type: "host" };
export const NODE: ToolKind = { type: "helper", tool: "node" };
export const WORKSPACE: WorkspaceSpec = {
	project: "project-1",
	device: "device-1",
	name: null,
	start_at_boot: false,
};
export const PROJECT: ProjectSettings = {
	project: "project-1",
	device: "device-1",
	resume_on_restart: true,
	ignored_ports: [5432],
	git_author: null,
};

export const NO_LIMITS: Limits = {
	max_started: null,
	max_running: null,
	usage_cap_percent: null,
	expires_at: null,
};
export const ACP_AGENT: AcpAgent = {
	id: "acp-1",
	device: "device-1",
	name: "Agent",
	program: "agent",
	args: ["acp"],
	env: ["API_KEY"],
};
export const PERMISSION: Permission = {
	id: "permission-1",
	holder: { kind: "agent", agent: "agent-1" },
	home: "device-1",
	devices: ["device-1"],
	vendors: ["claude"],
	accounts: null,
	places: null,
	depth: 3,
	limits: NO_LIMITS,
};

export const TASK: Task = {
	id: "task-1",
	name: "Triage",
	prompt: "Look at the new issues",
	trigger: { type: "every", minutes: 15 },
	target: { type: "agent", device: "device-1", agent: "agent-1" },
	enabled: true,
	permission: "permission-1",
	made_by: { type: "user" },
	next_run: null,
	last_run: null,
};

export const ORIGIN: SourceKind = { kind: "git", url: "https://example.com/example/agent-skills" };
export const LOCK: SkillLock = { skills: [], committed: false };

const SEEN: ProposalSeen = { tree: "tree-1", base: null };

export const reset = (seq: number): TimelineUpdate => ({
	type: "reset",
	seq,
	items: [],
	has_older: false,
});
export const events = (seq: number): TimelineUpdate => ({ type: "events", seq, events: [] });

export type Case = [name: string, call: (source: DataSource) => Promise<unknown>, request: Request];

/** The requests that answer with what came of an action. */
export const ACTIONS: Case[] = [
	["startAgent", (s) => s.startAgent(SPEC), { kind: "start_agent", spec: SPEC }],
	[
		"sendInput",
		(s) => s.sendInput("agent-1", INPUT, "steer"),
		{ kind: "send_input", agent: "agent-1", input: INPUT, mode: "steer" },
	],
	[
		"cancelQueued",
		(s) => s.cancelQueued("agent-1", "item-1"),
		{ kind: "cancel_queued", agent: "agent-1", item: "item-1" },
	],
	["interrupt", (s) => s.interrupt("agent-1"), { kind: "interrupt", agent: "agent-1" }],
	[
		"setPermission",
		(s) => s.setPermission("agent-1", "accept_edits"),
		{ kind: "set_permission", agent: "agent-1", mode: "accept_edits" },
	],
	[
		"setModel",
		(s) => s.setModel("agent-1", "opus"),
		{ kind: "set_model", agent: "agent-1", model: "opus", account: null },
	],
	[
		"setModel to another account",
		(s) => s.setModel("agent-1", "gpt-5.5", "account-2"),
		{ kind: "set_model", agent: "agent-1", model: "gpt-5.5", account: "account-2" },
	],
	["stopAgent", (s) => s.stopAgent("agent-1"), { kind: "stop_agent", agent: "agent-1" }],
	[
		"stopProcess",
		(s) => s.stopProcess("agent-1", 4242, 1_700_000),
		{ kind: "stop_process", agent: "agent-1", pid: 4242, start: 1_700_000 },
	],
	[
		"letProcessRun",
		(s) => s.letProcessRun("agent-1", 4242, 1_700_000),
		{ kind: "let_process_run", agent: "agent-1", pid: 4242, start: 1_700_000 },
	],
	["startNow", (s) => s.startNow("agent-1"), { kind: "start_now", agent: "agent-1" }],
	["restartCli", (s) => s.restartCli("agent-1"), { kind: "restart_cli", agent: "agent-1" }],
	[
		"switchAgent",
		(s) => s.switchAgent("agent-1", { ask: "now", go_on: true }),
		{ kind: "switch_agent", agent: "agent-1", ask: { ask: "now", go_on: true } },
	],
	[
		"clearRunaway",
		(s) => s.clearRunaway("agent-1", "leftover", 4242, 1_700_000),
		{
			kind: "clear_runaway",
			agent: "agent-1",
			runaway: "leftover",
			pid: 4242,
			start: 1_700_000,
		},
	],
	[
		"dismissRunGate",
		(s) => s.dismissRunGate("gate-1", true),
		{ kind: "dismiss_run_gate", gate: "gate-1", dismissed: true },
	],
	["dismissMcp", (s) => s.dismissMcp("agent-1"), { kind: "dismiss_mcp", agent: "agent-1" }],
	["deleteAgent", (s) => s.deleteAgent("agent-1"), { kind: "delete_agent", agent: "agent-1" }],
	[
		"deleteAgent",
		(s) => s.deleteAgent("agent-1", true),
		{ kind: "delete_agent", agent: "agent-1", worktree: true },
	],
	[
		"moveAgent",
		(s) => s.moveAgent("device-1", "agent-1", "device-2", MOVE_TO, true),
		{
			kind: "move_agent",
			device: "device-1",
			agent: "agent-1",
			from: "device-2",
			to: MOVE_TO,
			stop: true,
		},
	],
	[
		"moveAgent",
		(s) => s.moveAgent("device-1", "agent-1", "device-2", MOVE_TO, false, MOVE_WORK, NEW_PLACE),
		{
			kind: "move_agent",
			device: "device-1",
			agent: "agent-1",
			from: "device-2",
			to: MOVE_TO,
			stop: false,
			work: MOVE_WORK,
			make: NEW_PLACE,
		},
	],
	[
		"lookAtMake",
		(s) => s.lookAtMake("device-1", "agent-1", "device-2", "device-3", "account-1", null),
		{
			kind: "look_at_make",
			device: "device-1",
			agent: "agent-1",
			from: "device-2",
			to: "device-3",
			account: "account-1",
			model: null,
		},
	],
	[
		"stopMaking",
		(s) => s.stopMaking("device-1", "making-1"),
		{ kind: "stop_making", device: "device-1", making: "making-1" },
	],
	[
		"renameAgent",
		(s) => s.renameAgent("agent-1", "Release notes"),
		{ kind: "rename_agent", agent: "agent-1", title: "Release notes" },
	],
	["continueHere", (s) => s.continueHere("agent-1"), { kind: "continue_here", agent: "agent-1" }],
	[
		"takeOver",
		(s) => s.takeOver("agent-1", "after_turn"),
		{ kind: "take_over", agent: "agent-1", mode: "after_turn" },
	],
	[
		"answer",
		(s) => s.answer("attention-1", ANSWER),
		{ kind: "answer", event: "attention-1", answer: ANSWER },
	],
	[
		"answer with pills",
		(s) => s.answer("attention-1", { type: "text", text: "Like \uFFFC" }, [AGENT_PILL]),
		{
			kind: "answer",
			event: "attention-1",
			answer: { type: "text", text: "Like \uFFFC" },
			refs: [AGENT_PILL],
		},
	],
	[
		"setDeviceSettings",
		(s) => s.setDeviceSettings(SETTINGS),
		{ kind: "set_device_settings", settings: SETTINGS },
	],
	[
		"createWorkspace",
		(s) => s.createWorkspace(WORKSPACE),
		{ kind: "create_workspace", spec: WORKSPACE },
	],
	[
		"startWorkspace",
		(s) => s.startWorkspace("workspace-1"),
		{ kind: "start_workspace", workspace: "workspace-1" },
	],
	[
		"stopWorkspace",
		(s) => s.stopWorkspace("workspace-1"),
		{ kind: "stop_workspace", workspace: "workspace-1" },
	],
	[
		"deleteWorkspace",
		(s) => s.deleteWorkspace("workspace-1", true),
		{ kind: "delete_workspace", workspace: "workspace-1", discard_unpushed: true },
	],
	[
		"setProjectWorktrees",
		(s) =>
			s.setProjectWorktrees("dev-1", "project-1", { copy: [".env"], setup: "pnpm install" }),
		{
			kind: "set_project_worktrees",
			device: "dev-1",
			project: "project-1",
			worktrees: { copy: [".env"], setup: "pnpm install" },
		},
	],
	[
		"setProjectSaving",
		(s) => s.setProjectSaving("dev-1", "project-1", true),
		{ kind: "set_project_saving", device: "dev-1", project: "project-1", large: true },
	],
	[
		"setProjectCommands",
		(s) => s.setProjectCommands("dev-1", "project-1", [{ name: "Test", command: "pnpm test" }]),
		{
			kind: "set_project_commands",
			device: "dev-1",
			project: "project-1",
			commands: [{ name: "Test", command: "pnpm test" }],
		},
	],
	[
		"findProjectCommands",
		(s) => s.findProjectCommands("dev-1", "/Users/me/example-app"),
		{ kind: "find_project_commands", device: "dev-1", path: "/Users/me/example-app" },
	],
	[
		"setProjectNotify",
		(s) => s.setProjectNotify("dev-1", "project-1", "needs_you"),
		{
			kind: "set_project_notify",
			device: "dev-1",
			project: "project-1",
			level: "needs_you",
		},
	],
	[
		"setProjectRouting",
		(s) => s.setProjectRouting("dev-1", "project-1", [{ account: "acct-1", model: "opus" }]),
		{
			kind: "set_project_routing",
			device: "dev-1",
			project: "project-1",
			steps: [{ account: "acct-1", model: "opus" }],
		},
	],
	[
		"readSavedFiles",
		(s) => s.readSavedFiles("dev-1"),
		{ kind: "read_saved_files", device: "dev-1" },
	],
	[
		"deleteSavedFiles",
		(s) => s.deleteSavedFiles("dev-1"),
		{ kind: "delete_saved_files", device: "dev-1" },
	],
	[
		"setProjectSettings",
		(s) => s.setProjectSettings(PROJECT),
		{ kind: "set_project_settings", settings: PROJECT },
	],
	[
		"setProjectHidden",
		(s) => s.setProjectHidden("project-1", true),
		{ kind: "set_project_hidden", project: "project-1", hidden: true },
	],
	[
		"setProjectOwn",
		(s) => s.setProjectOwn("project-1", true),
		{ kind: "set_project_own", project: "project-1", own: true },
	],
	[
		"addProjectFolder",
		(s) => s.addProjectFolder("dev-1", "/Users/you/code/comet"),
		{ kind: "add_project_folder", device: "dev-1", path: "/Users/you/code/comet" },
	],
	[
		"cloneUrl",
		(s) => s.cloneUrl("dev-1", "https://github.com/owner/comet.git", "~/code", "comet"),
		{
			kind: "clone_url",
			device: "dev-1",
			url: "https://github.com/owner/comet.git",
			parent: "~/code",
			name: "comet",
		},
	],
	[
		"removeCommandRule",
		(s) => s.removeCommandRule("device-1", "project-1", { command: "git show", exact: false }),
		{
			kind: "remove_command_rule",
			device: "device-1",
			project: "project-1",
			rule: { command: "git show", exact: false },
		},
	],
	[
		"removeAllowedEdit",
		(s) => s.removeAllowedEdit("device-1", "project-1", "git_hooks"),
		{
			kind: "remove_allowed_edit",
			device: "device-1",
			project: "project-1",
			edit: "git_hooks",
		},
	],
	[
		"windDown",
		(s) => s.windDown("device-1", 600),
		{ kind: "wind_down", device: "device-1", window_secs: 600 },
	],
	[
		"signInChatGpt",
		(s) => s.signInChatGpt("device-1"),
		{ kind: "sign_in_chatgpt", device: "device-1" },
	],
	[
		"signInOpenRouter",
		(s) => s.signInOpenRouter("device-1", 2500),
		{ kind: "sign_in_openrouter", device: "device-1", label: null, limit_cents: 2500 },
	],
	[
		"checkGithubApp",
		(s) => s.checkGithubApp("device-1"),
		{ kind: "check_github_app", device: "device-1" },
	],
	[
		"forgetCredential",
		(s) => s.forgetCredential("device-1", "credential-1"),
		{ kind: "forget_credential", device: "device-1", credential: "credential-1" },
	],
	[
		"setAcpAgent",
		(s) => s.setAcpAgent("device-1", ACP_AGENT, [{ name: "API_KEY", value: "value-1" }]),
		{
			kind: "set_acp_agent",
			device: "device-1",
			agent: ACP_AGENT,
			env: [{ name: "API_KEY", value: "value-1" }],
		},
	],
	[
		"deleteAcpAgent",
		(s) => s.deleteAcpAgent("device-1", "acp-1"),
		{ kind: "delete_acp_agent", device: "device-1", id: "acp-1" },
	],
	[
		"modelAction",
		(s) =>
			s.modelAction("device-1", {
				action: "load",
				server: "srv-1",
				model: "qwen3.6-35b-a3b",
			}),
		{
			kind: "model_action",
			device: "device-1",
			action: { action: "load", server: "srv-1", model: "qwen3.6-35b-a3b" },
		},
	],
	[
		"grantPermission",
		(s) => s.grantPermission(PERMISSION),
		{ kind: "grant_permission", permission: PERMISSION },
	],
	[
		"grantPermission",
		(s) =>
			s.grantPermission(PERMISSION, [
				{ right: { type: "start", device: "device-1" }, until: 1_000 },
			]),
		{
			kind: "grant_permission",
			permission: PERMISSION,
			removed: [{ right: { type: "start", device: "device-1" }, until: 1_000 }],
		},
	],
	[
		"revokePermission",
		(s) => s.revokePermission("permission-1"),
		{ kind: "revoke_permission", permission: "permission-1" },
	],
	[
		"grantControl",
		(s) => s.grantControl("agent-1", "device-1", "agent-2", "device-2", "reply_ends", "key-1"),
		{
			kind: "grant_control",
			holder: "agent-1",
			holder_device: "device-1",
			target: "agent-2",
			target_device: "device-2",
			until: "reply_ends",
			message: "key-1",
		},
	],
	[
		"takeBackControl",
		(s) => s.takeBackControl("agent-1", "device-1", "agent-2", "device-2"),
		{
			kind: "take_back_control",
			holder: "agent-1",
			holder_device: "device-1",
			target: "agent-2",
			target_device: "device-2",
		},
	],
	[
		"takeBackMove",
		(s) => s.takeBackMove("device-1", { device: "device-1", agent: "agent-1" }, "device-2"),
		{
			kind: "take_back_move",
			device: "device-1",
			agent: { device: "device-1", agent: "agent-1" },
			to: "device-2",
		},
	],
	[
		"mintKey",
		(s) => s.mintKey("device-1", "ci-bot", PERMISSION),
		{ kind: "mint_key", device: "device-1", name: "ci-bot", permission: PERMISSION },
	],
	[
		"saveTask",
		(s) => s.saveTask("device-1", TASK),
		{ kind: "save_task", device: "device-1", task: TASK },
	],
	[
		"setTaskEnabled",
		(s) => s.setTaskEnabled("device-1", "task-1", false),
		{ kind: "set_task_enabled", device: "device-1", task: "task-1", enabled: false },
	],
	[
		"askDispatcher",
		(s) => s.askDispatcher("device-1", "Review new PRs", "account-1", true),
		{
			kind: "ask_dispatcher",
			device: "device-1",
			text: "Review new PRs",
			account: "account-1",
			new: true,
		},
	],
	[
		"askDispatcher with pills",
		(s) => s.askDispatcher("device-1", "Ask \uFFFC", "account-1", false, [AGENT_PILL]),
		{
			kind: "ask_dispatcher",
			device: "device-1",
			text: "Ask \uFFFC",
			account: "account-1",
			new: false,
			refs: [AGENT_PILL],
		},
	],
	[
		"askDispatcher with a file",
		(s) =>
			s.askDispatcher(
				"device-1",
				"Fix \uFFFC",
				"account-1",
				false,
				[{ type: "attachment", id: "att-1" }],
				["att-1"]
			),
		{
			kind: "ask_dispatcher",
			device: "device-1",
			text: "Fix \uFFFC",
			account: "account-1",
			new: false,
			refs: [{ type: "attachment", id: "att-1" }],
			attachments: ["att-1"],
		},
	],
	[
		"actOnChat",
		(s) => s.actOnChat("device-1", "agent-1", { type: "rename", title: "Slow login" }),
		{
			kind: "act_on_chat",
			device: "device-1",
			agent: "agent-1",
			action: { type: "rename", title: "Slow login" },
		},
	],
	[
		"readNote",
		(s) => s.readNote("device-1", "project-1", "note-1", null),
		{
			kind: "read_note",
			device: "device-1",
			project: "project-1",
			note: "note-1",
			version: null,
		},
	],
	[
		"saveNote",
		(s) =>
			s.saveNote("device-1", "project-1", "note-1", {
				base: "ab",
				title: "Release checklist",
				body: "- [ ] Tag\n",
				deleted: false,
			}),
		{
			kind: "save_note",
			device: "device-1",
			project: "project-1",
			note: "note-1",
			base: "ab",
			title: "Release checklist",
			body: "- [ ] Tag\n",
			deleted: false,
		},
	],
	[
		"noteHistory",
		(s) => s.noteHistory("device-1", "project-1", "note-1"),
		{ kind: "note_history", device: "device-1", project: "project-1", note: "note-1" },
	],
	[
		"confirmPlan",
		(s) => s.confirmPlan("device-1", 3),
		{ kind: "confirm_plan", device: "device-1", plan: 3 },
	],
	[
		"dismissPlan",
		(s) => s.dismissPlan("device-1", 3),
		{ kind: "dismiss_plan", device: "device-1", plan: 3 },
	],
	[
		"undoDispatcherAction",
		(s) => s.undoDispatcherAction("device-1", "key-1"),
		{ kind: "undo_dispatcher_action", device: "device-1", action: "key-1" },
	],
	["deleteTask", (s) => s.deleteTask("task-1"), { kind: "delete_task", task: "task-1" }],
	["runTaskNow", (s) => s.runTaskNow("task-1"), { kind: "run_task_now", task: "task-1" }],
	[
		"setHookOn",
		(s) => s.setHookOn("task-1", false),
		{ kind: "set_hook_on", task: "task-1", on: false },
	],
	[
		"setHookAddress",
		(s) => s.setHookAddress("device-1", { kind: "own", base: "https://hooks.example.com" }),
		{
			kind: "set_hook_address",
			device: "device-1",
			address: { kind: "own", base: "https://hooks.example.com" },
		},
	],
	[
		"rotateHookToken",
		(s) => s.rotateHookToken("task-1"),
		{ kind: "rotate_hook_token", task: "task-1" },
	],
	[
		"setHookSecret",
		(s) => s.setHookSecret("task-1", "test-not-a-real-secret"),
		{ kind: "set_hook_secret", task: "task-1", secret: "test-not-a-real-secret" },
	],
	[
		"listPulls",
		(s) => s.listPulls("project-1", "open"),
		{ kind: "list_pulls", project: "project-1", state: "open" },
	],
	[
		"listBranches",
		(s) => s.listBranches("project-1"),
		{ kind: "list_branches", project: "project-1" },
	],
	[
		"getPull",
		(s) => s.getPull("device-1", "owner/repo", 7),
		{ kind: "get_pull", device: "device-1", repo: "owner/repo", number: 7 },
	],
	[
		"pullFiles",
		(s) => s.pullFiles("device-1", "owner/repo", 7, 2),
		{ kind: "pull_files", device: "device-1", repo: "owner/repo", number: 7, page: 2 },
	],
	[
		"pullComments",
		(s) => s.pullComments("device-1", "owner/repo", 7),
		{ kind: "pull_comments", device: "device-1", repo: "owner/repo", number: 7 },
	],
	[
		"pullChecks",
		(s) => s.pullChecks("device-1", "owner/repo", 7),
		{ kind: "pull_checks", device: "device-1", repo: "owner/repo", number: 7 },
	],
	[
		"pullAction",
		(s) => s.pullAction("owner/repo", 7, { action: "merge", method: "squash" }, "abc123"),
		{
			kind: "pull_action",
			repo: "owner/repo",
			number: 7,
			action: { action: "merge", method: "squash" },
			expect_sha: "abc123",
		},
	],
	[
		"pullsDue",
		(s) => s.pullsDue("device-1", "owner/repo"),
		{ kind: "pulls_due", device: "device-1", repo: "owner/repo" },
	],
	[
		"linkPull",
		(s) => s.linkPull("agent-1", 7),
		{ kind: "link_pull", agent: "agent-1", number: 7 },
	],
	[
		"unlinkPull",
		(s) => s.unlinkPull("agent-1", "owner/repo", 7),
		{ kind: "unlink_pull", agent: "agent-1", repo: "owner/repo", number: 7 },
	],
	[
		"beginGithubSignIn",
		(s) => s.beginGithubSignIn("device-1", null),
		{ kind: "begin_github_sign_in", device: "device-1", client_id: null },
	],
	[
		"cancelGithubSignIn",
		(s) => s.cancelGithubSignIn("device-1", "sign-in-1"),
		{ kind: "cancel_github_sign_in", device: "device-1", sign_in: "sign-in-1" },
	],
	[
		"checkGithubSignIn",
		(s) => s.checkGithubSignIn("device-1", "sign-in-1"),
		{ kind: "check_github_sign_in", device: "device-1", sign_in: "sign-in-1" },
	],
	[
		"getPull on GitLab",
		(s) => s.getPull("device-1", "group/sub/app", 7, "gitlab.example.com"),
		{
			kind: "get_pull",
			device: "device-1",
			repo: "group/sub/app",
			number: 7,
			host: "gitlab.example.com",
		},
	],
	[
		"pullFiles on GitLab",
		(s) => s.pullFiles("device-1", "group/app", 7, 2, "gitlab.com"),
		{
			kind: "pull_files",
			device: "device-1",
			repo: "group/app",
			number: 7,
			page: 2,
			host: "gitlab.com",
		},
	],
	[
		"pullAction on GitLab",
		(s) =>
			s.pullAction("group/app", 7, { action: "approve" }, "abc123", {
				host: "gitlab.com",
				forge: "gitlab",
			}),
		{
			kind: "pull_action",
			repo: "group/app",
			number: 7,
			action: { action: "approve" },
			expect_sha: "abc123",
			host: "gitlab.com",
			forge: "gitlab",
		},
	],
	[
		"pullsDue on GitLab",
		(s) => s.pullsDue("device-1", "group/app", "gitlab.com"),
		{ kind: "pulls_due", device: "device-1", repo: "group/app", host: "gitlab.com" },
	],
	[
		"unlinkPull on GitLab",
		(s) => s.unlinkPull("agent-1", "group/app", 7, "gitlab.com"),
		{ kind: "unlink_pull", agent: "agent-1", repo: "group/app", number: 7, host: "gitlab.com" },
	],
	[
		"beginForgeSignIn",
		(s) =>
			s.beginForgeSignIn("device-1", "gitlab", "gitlab.com", {
				client_id: "abc",
				read_only: false,
			}),
		{
			kind: "begin_forge_sign_in",
			device: "device-1",
			forge: "gitlab",
			host: "gitlab.com",
			setup: { client_id: "abc", read_only: false },
		},
	],
	[
		"cancelForgeSignIn",
		(s) => s.cancelForgeSignIn("device-1", "sign-in-1"),
		{ kind: "cancel_forge_sign_in", device: "device-1", sign_in: "sign-in-1" },
	],
	[
		"checkForgeSignIn",
		(s) => s.checkForgeSignIn("device-1", "sign-in-1"),
		{ kind: "check_forge_sign_in", device: "device-1", sign_in: "sign-in-1" },
	],
	[
		"setForgeToken",
		(s) =>
			s.setForgeToken("device-1", "gitlab", "gitlab.example.com", "test-not-a-real-token", {
				url: "https://gitlab.example.com/gitlab",
				read_only: true,
			}),
		{
			kind: "set_forge_token",
			device: "device-1",
			forge: "gitlab",
			host: "gitlab.example.com",
			token: "test-not-a-real-token",
			setup: { url: "https://gitlab.example.com/gitlab", read_only: true },
		},
	],
	[
		"forgetForgeSignIn",
		(s) => s.forgetForgeSignIn("device-1", "gitlab", "gitlab.com"),
		{ kind: "forget_forge_sign_in", device: "device-1", forge: "gitlab", host: "gitlab.com" },
	],
	[
		"setForgeProjectToken",
		(s) =>
			s.setForgeProjectToken(
				"device-1",
				"gitlab",
				"gitlab.example.com",
				"group/app",
				"test-not-a-real-token",
				{ read_only: false }
			),
		{
			kind: "set_forge_project_token",
			device: "device-1",
			forge: "gitlab",
			host: "gitlab.example.com",
			path: "group/app",
			token: "test-not-a-real-token",
			setup: { read_only: false },
		},
	],
	[
		"beginCliLogin",
		(s) => s.beginCliLogin("device-1", "account-1", true),
		{ kind: "begin_cli_login", device: "device-1", account: "account-1", device_code: true },
	],
	[
		"finishCliLogin",
		(s) => s.finishCliLogin("device-1", "sign-in-1", "code-1"),
		{ kind: "finish_cli_login", device: "device-1", sign_in: "sign-in-1", code: "code-1" },
	],
	[
		"checkCliLogin",
		(s) => s.checkCliLogin("device-1", "sign-in-1"),
		{ kind: "check_cli_login", device: "device-1", sign_in: "sign-in-1" },
	],
	[
		"cancelCliLogin",
		(s) => s.cancelCliLogin("device-1", "sign-in-1"),
		{ kind: "cancel_cli_login", device: "device-1", sign_in: "sign-in-1" },
	],
	[
		"addSkillSource",
		(s) => s.addSkillSource("device-1", "agent-skills", ORIGIN, null, "own"),
		{
			kind: "skill_source_add",
			device: "device-1",
			name: "agent-skills",
			origin: ORIGIN,
			default_ref: null,
			trust: "own",
		},
	],
	[
		"fetchSkillSource",
		(s) => s.fetchSkillSource("device-1", "source-1"),
		{ kind: "skill_source_fetch", device: "device-1", source: "source-1" },
	],
	[
		"removeSkillSource",
		(s) => s.removeSkillSource("device-1", "source-1"),
		{ kind: "skill_source_remove", device: "device-1", source: "source-1" },
	],
	[
		"setProjectSkills",
		(s) => s.setProjectSkills("device-1", "project-1", LOCK),
		{ kind: "skills_set_project", device: "device-1", project: "project-1", lock: LOCK },
	],
	[
		"applySkills",
		(s) => s.applySkills("device-1", "project-1"),
		{ kind: "skills_apply", device: "device-1", project: "project-1" },
	],
	[
		"scanSkills",
		(s) => s.scanSkills("device-1", SPEC.place),
		{ kind: "skills_scan", device: "device-1", place: SPEC.place },
	],
	[
		"skillTreesNeeded",
		(s) => s.skillTreesNeeded("device-1", LOCK),
		{ kind: "skills_trees_needed", device: "device-1", lock: LOCK },
	],
	[
		"answerSkillProposal",
		(s) => s.answerSkillProposal("proposal-1", "approve", true),
		{
			kind: "skill_proposal_action",
			proposal: "proposal-1",
			action: "approve",
			push: true,
			fork: null,
			seen: null,
		},
	],
	[
		"answerSkillProposal",
		(s) => s.answerSkillProposal("proposal-1", "approve", false, "my-skill"),
		{
			kind: "skill_proposal_action",
			proposal: "proposal-1",
			action: "approve",
			push: false,
			fork: "my-skill",
			seen: null,
		},
	],
	[
		"answerSkillProposal",
		(s) => s.answerSkillProposal("proposal-1", "approve", false, undefined, SEEN),
		{
			kind: "skill_proposal_action",
			proposal: "proposal-1",
			action: "approve",
			push: false,
			fork: null,
			seen: SEEN,
		},
	],
	[
		"skillProposalDiff",
		(s) => s.skillProposalDiff("proposal-1"),
		{ kind: "skill_proposal_diff", proposal: "proposal-1" },
	],
	[
		"planGlobalSkills",
		(s) => s.planGlobalSkills("device-1"),
		{ kind: "skills_globals_plan", device: "device-1" },
	],
	[
		"applyGlobalSkills",
		(s) => s.applyGlobalSkills("device-1", "plan-1", ["/home/me/.claude/skills/review"]),
		{
			kind: "skills_globals_apply",
			device: "device-1",
			plan_hash: "plan-1",
			picks: ["/home/me/.claude/skills/review"],
		},
	],
	[
		"undoGlobalSkills",
		(s) => s.undoGlobalSkills("device-1"),
		{ kind: "skills_globals_undo", device: "device-1" },
	],
	[
		"moveSkillLibrary",
		(s) => s.moveSkillLibrary("device-1"),
		{ kind: "move_skill_library", device: "device-1" },
	],
	[
		"pushSkillSource",
		(s) => s.pushSkillSource("device-1", "source-1"),
		{ kind: "skill_source_push", device: "device-1", source: "source-1" },
	],
	["checkHost", (s) => s.checkHost("device-1"), { kind: "check_host", device: "device-1" }],
	[
		"applyHost",
		(s) => s.applyHost("device-1", ["caps.parent"]),
		{ kind: "apply_host", device: "device-1", items: ["caps.parent"] },
	],
	[
		"installTool",
		(s) => s.installTool("device-1", HOST, NODE),
		{ kind: "install_tool", device: "device-1", place: HOST, tool: NODE, version: null },
	],
	[
		"removeTool",
		(s) => s.removeTool("device-1", HOST, NODE),
		{ kind: "remove_tool", device: "device-1", place: HOST, tool: NODE },
	],
	[
		"listSnapshots",
		(s) => s.listSnapshots("workspace-1"),
		{ kind: "list_snapshots", workspace: "workspace-1" },
	],
	[
		"restoreSnapshot",
		(s) => s.restoreSnapshot("workspace-1", "snap-1", false, true),
		{
			kind: "restore_snapshot",
			workspace: "workspace-1",
			snapshot: "snap-1",
			as_new: false,
			discard_unsaved: true,
		},
	],
	[
		"planMove",
		(s) => s.planMove("device-1", "ws-alpha"),
		{ kind: "plan_move", device: "device-1", instance: "ws-alpha" },
	],
	[
		"runMoveStep",
		(s) => s.runMoveStep("move-1", "copy"),
		{ kind: "run_move_step", moving: "move-1", step: "copy" },
	],
	["moveBack", (s) => s.moveBack("move-1"), { kind: "move_back", moving: "move-1" }],
	["retireMove", (s) => s.retireMove("move-1"), { kind: "retire_move", moving: "move-1" }],
	[
		"installAcpAgent",
		(s) => s.installAcpAgent("device-1", "gemini", "0.12.0", HOST, true),
		{
			kind: "install_acp_agent",
			device: "device-1",
			agent: "gemini",
			version: "0.12.0",
			place: HOST,
			confirm_unchecked: true,
		},
	],
	[
		"acceptLicense",
		(s) => s.acceptLicense("device-1", "android-sdk-license", "abc123"),
		{
			kind: "accept_license",
			device: "device-1",
			license: "android-sdk-license",
			text_sha256: "abc123",
		},
	],
	[
		"openTerminal",
		(s) => s.openTerminal("agent-1", { type: "shell" }, { cols: 120, rows: 32 }),
		{ kind: "terminal_open", agent: "agent-1", runs: { type: "shell" }, cols: 120, rows: 32 },
	],
	[
		"openTerminal for a command",
		(s) =>
			s.openTerminal(
				"agent-1",
				{ type: "run", command: "pnpm test", private: true },
				{ cols: 80, rows: 24 }
			),
		{
			kind: "terminal_open",
			agent: "agent-1",
			runs: { type: "run", command: "pnpm test", private: true },
			cols: 80,
			rows: 24,
		},
	],
	[
		"interruptTerminal",
		(s) => s.interruptTerminal("terminal-1"),
		{ kind: "terminal_interrupt", terminal: "terminal-1" },
	],
	[
		"interruptTerminal by force",
		(s) => s.interruptTerminal("terminal-1", true),
		{ kind: "terminal_interrupt", terminal: "terminal-1", force: true },
	],
	[
		"closeTerminal",
		(s) => s.closeTerminal("terminal-1"),
		{ kind: "terminal_close", terminal: "terminal-1", force: false },
	],
	[
		"closeTerminal by force",
		(s) => s.closeTerminal("terminal-1", true),
		{ kind: "terminal_close", terminal: "terminal-1", force: true },
	],
	[
		"renameTerminal",
		(s) => s.renameTerminal("terminal-1", "dev server"),
		{ kind: "terminal_rename", terminal: "terminal-1", title: "dev server" },
	],
	[
		"moveTerminal",
		(s) => s.moveTerminal("terminal-1"),
		{ kind: "terminal_move", terminal: "terminal-1" },
	],
];

/** The requests that can fail but answer with nothing. */
export const UNITS: Case[] = [
	["markSeen", (s) => s.markSeen("agent-1"), { kind: "mark_seen", agent: "agent-1" }],
	["refreshUsage", (s) => s.refreshUsage(null), { kind: "refresh_usage", account: null }],
	["usageOpened", (s) => s.usageOpened(), { kind: "usage_opened" }],
	["refreshLinks", (s) => s.refreshLinks("link-1"), { kind: "refresh_links", link: "link-1" }],
	["restartMaxd", (s) => s.restartMaxd("link-1"), { kind: "restart_maxd", link: "link-1" }],
	[
		"renameDevice",
		(s) => s.renameDevice("link-1", "build server"),
		{ kind: "rename_device", link: "link-1", name: "build server" },
	],
	["removeDevice", (s) => s.removeDevice("link-1"), { kind: "remove_device", link: "link-1" }],
	["startLocalMaxd", (s) => s.startLocalMaxd(), { kind: "start_local_maxd" }],
	["cancelSignIn", (s) => s.cancelSignIn(), { kind: "cancel_sign_in" }],
	[
		"uninstallLocalMaxd",
		(s) => s.uninstallLocalMaxd(true),
		{ kind: "uninstall_local_maxd", delete_data: true },
	],
	[
		"loadOlder",
		(s) => s.loadOlder("agent-1", 40),
		{ kind: "load_older", agent: "agent-1", before: 40 },
	],
	[
		"setAgentDefaults",
		(s) => s.setAgentDefaults({ limits: NO_LIMITS, depth: 2 }),
		{ kind: "set_agent_defaults", defaults: { limits: NO_LIMITS, depth: 2 } },
	],
	[
		"setDeviceLink",
		(s) => s.setDeviceLink("device-1", "device-2", false),
		{ kind: "set_device_link", device: "device-1", peer: "device-2", on: false },
	],
	[
		"attachTerminal",
		(s) => s.attachTerminal("terminal-1", 4096),
		{ kind: "terminal_attach", terminal: "terminal-1", after: 4096 },
	],
	[
		"attachTerminal from the start",
		(s) => s.attachTerminal("terminal-1", null),
		{ kind: "terminal_attach", terminal: "terminal-1", after: null },
	],
	[
		"detachTerminal",
		(s) => s.detachTerminal("terminal-1"),
		{ kind: "terminal_detach", terminal: "terminal-1" },
	],
	[
		"resizeTerminal",
		(s) => s.resizeTerminal("terminal-1", { cols: 100, rows: 30 }),
		{ kind: "terminal_resize", terminal: "terminal-1", cols: 100, rows: 30 },
	],
];
