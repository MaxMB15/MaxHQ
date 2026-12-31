// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { choose, deviceCard, openDeviceTab, settingsCard } from "@/test/settings";
import type { DataSource } from "@maxhq/shared/data/source";
import {
	ACCESS_ASK_SINCE,
	AGENT_LIMITS_SINCE,
	DEFAULT_WORKTREES_FOLDER,
	type Entity,
	FCM_SINCE,
	type NetworkAccess,
	NOTIFY_DEFAULTS,
	ROUTING_DEFAULTS,
	PICTURE_SETTINGS_SINCE,
	CLEAN_UP_DEFAULTS,
	SAVED_FILES_DEFAULTS,
	STATUSES_SINCE,
	WINDOWS_SHELL_SINCE,
} from "@maxhq/shared/bindings";
import { DEFAULT_MOVE_LIMITS } from "@maxhq/shared/settings/move-limits";
import { DEFAULT_ACTION_SETTINGS } from "@maxhq/shared/actions/settings";
import { DEFAULT_CONTAINER_TOKENS } from "@maxhq/shared/forge/container-tokens";
import { DEFAULT_GITLAB_SETTINGS } from "@maxhq/shared/forge/gitlab-settings";
import { MOCK_TEST_HOST_SETTINGS } from "@maxhq/shared/data/mock-test-hosts";
import { NO_LIMIT_WARNING } from "@maxhq/shared/settings/memory";
import { filledPictures } from "@maxhq/shared/settings/pictures";
import { MOCK_CLI_UPDATES } from "@maxhq/shared/data/mock-clis";
import { LOADED_MODEL, MAC_SERVER } from "@maxhq/shared/data/mock-local-models";
import { DEVBOX, MAC } from "@maxhq/shared/data/mock-view";
import { LOCAL_MODEL_DEFAULTS } from "@maxhq/shared/local-models/models";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

// "Saved" passes after two seconds, and a busy machine can take longer than
// that to find the card it's on. Here it stays until a test moves the clock.
const HELD_MS = vi.hoisted(() => 600_000);
vi.mock("@maxhq/shared/lib/note-time", () => ({ NOTE_MS: HELD_MS }));

afterEach(() => {
	vi.useRealTimers();
});

// The mock source with devbox on `os`, its maxd speaking `protocol`.
const devboxAs =
	(os: string, protocol: number) =>
	(source: DataSource): DataSource => ({
		...source,
		snapshot: async () => {
			const snapshot = await source.snapshot();
			const entities = snapshot.entities.map((e): Entity => {
				if (e.entity === "device" && e.id === "dev-devbox") return { ...e, os };
				if (e.entity === "device_link" && e.device === "dev-devbox")
					return { ...e, protocol };
				return e;
			});
			return { ...snapshot, entities };
		},
	});

// The mock source with a second network and pool on devbox.
const twoOfEach = (source: DataSource): DataSource => ({
	...source,
	snapshot: async () => {
		const snapshot = await source.snapshot();
		const entities = snapshot.entities.map((e): Entity =>
			e.entity === "device" && e.id === "dev-devbox"
				? {
						...e,
						workspace_host: {
							networks: ["agentbr0", "incusbr-lab"],
							pools: ["agents", "fast"],
						},
					}
				: e
		);
		return { ...snapshot, entities };
	},
});

// What each device keeps for its local models: the Mac has a default model.
const LOCAL_MODELS = {
	[MAC]: { ...LOCAL_MODEL_DEFAULTS, default_model: { server: MAC_SERVER, model: LOADED_MODEL } },
	[DEVBOX]: LOCAL_MODEL_DEFAULTS,
};

// How each device keeps its CLIs current, which no save here changes.
const CLI_UPDATES = {
	[MAC]: { cli_updates: MOCK_CLI_UPDATES[MAC], tool_updates: ["claude", "codex"] },
	[DEVBOX]: { cli_updates: MOCK_CLI_UPDATES[DEVBOX], tool_updates: ["claude", "codex"] },
};

// The device's page, which keeps its routes, ACP agents and device links.
const renderDevicePage = (link: string, scenario = "connected", wrap = (s: DataSource) => s) => {
	const source = wrap(mockSource({ now: () => NOW, tick: false, scenario }));
	const ui = createUiStore();
	ui.getState().setMode("devices");
	ui.getState().selectLink(link);
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	return { source };
};

// The device's tab in Settings, from its page's Settings button.
const renderDevice = async (link: string, scenario = "connected", wrap = (s: DataSource) => s) => {
	const rendered = renderDevicePage(link, scenario, wrap);
	fireEvent.click(await screen.findByRole("button", { name: /^Settings for / }));
	await screen.findByRole("dialog", { name: "Settings" });
	return rendered;
};

const section = (name: string) => deviceCard("Agents", `Settings for ${name}`);
const mode = async (name: string) =>
	within(await section(name)).getByRole("combobox", { name: /^Mode,/ });

const workspace = (name: string) => deviceCard("Resources", `Workspace settings for ${name}`);

const pick = async (name: string, text: string) => choose(await mode(name), text);

const settling = (name: string) => deviceCard("Agents", `Settling on ${name}`);

const limits = (name: string) => deviceCard("Agents", `Usage limits on ${name}`);

// The mock source with devbox's maxd from before inboxes.
const oldMaxd = (source: DataSource): DataSource => ({
	...source,
	snapshot: async () => {
		const snapshot = await source.snapshot();
		const entities = snapshot.entities.map((e): Entity =>
			e.entity === "device_link" && e.device === "dev-devbox" && e.capabilities
				? { ...e, capabilities: { ...e.capabilities, inbox: false } }
				: e
		);
		return { ...snapshot, entities };
	},
});

describe("device settings", () => {
	it("shows the default each device reports", async () => {
		await renderDevice("link-mac");
		expect(await mode("Mac")).toHaveTextContent("Auto");
		expect(within(await section("Mac")).getByText("Auto by default")).toBeInTheDocument();
	});

	it("names the default of the device's own system", async () => {
		await renderDevice("link-devbox");
		expect(
			within(await section("devbox")).getByText("Full access by default")
		).toBeInTheDocument();
	});

	it("asks before Full access becomes the default, naming what it risks", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		await pick("Mac", "Full access");
		const ask = await screen.findByRole("alertdialog", {
			name: "Make Full access the default on Mac?",
		});
		expect(within(ask).getByText(/^New agents there never ask before/)).toBeInTheDocument();
		fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(save).not.toHaveBeenCalled();

		await pick("Mac", "Full access");
		fireEvent.click(
			within(await screen.findByRole("alertdialog")).getByRole("button", {
				name: "Use Full access",
			})
		);
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({ device: "dev-mac", default_permission: "full_access" })
			)
		);
	});

	it("saves a new default mode on the device", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		await pick("Mac", "Ask first");

		expect(save).toHaveBeenCalledWith({
			device: "dev-mac",
			default_permission: "ask",
			workspace_network: null,
			workspace_pool: null,
			auto_settle_days: 5,
			snooze_at_limit: false,
			continue_claude_at_limit: false,
			continue_codex_at_limit: false,
			claude_effort: null,
			codex_effort: null,
			claude_compact_at: 0,
			codex_compact_at: 0,
			placement: "normal",
			...CLI_UPDATES[MAC],
			cursor_usage: false,
			keep_awake: "charger",
			idle_release_minutes: 60,
			memory_items: 256,
			history_mib: 256,
			claude_setup_token: false,
			shell_integration: true,
			read_other_agents: true,
			every_project: false,
			missing_access: "ask",
			claude_artifacts: true,
			dispatcher_acts: true,
			chat_gap_minutes: 30,
			reset_notice_hours: 24,
			unmarked_work: "left_running",
			actions: DEFAULT_ACTION_SETTINGS,
			run_gates: {
				every_seconds: 60,
				muted: [],
				phones_approve: true,
				finished_minutes: 60,
				manual_jobs: "blocking",
				pipeline_days: 7,
				start_approved: true,
			},
			gitlab: DEFAULT_GITLAB_SETTINGS,
			workflow_quiet_minutes: 60,
			worktrees: { folder: DEFAULT_WORKTREES_FOLDER, remove_settled: false },
			agent_guidance: true,
			chatgpt_sessions: true,
			fetch_worktrees: true,
			remembered_addresses: { days: 30, count: 8 },
			move_limits: DEFAULT_MOVE_LIMITS,
			repeat_alert_minutes: 10,
			notify: NOTIFY_DEFAULTS,
			routing: ROUTING_DEFAULTS,
			gitlab_containers: DEFAULT_CONTAINER_TOKENS,
			saved_files: SAVED_FILES_DEFAULTS,
			attachment_days: 90,
			clean_up: CLEAN_UP_DEFAULTS,
			checkout_folder: null,
			reset_notes: [],
			skill_library: null,
			network: {},
			local_models: LOCAL_MODELS[MAC],
			test_hosts: MOCK_TEST_HOST_SETTINGS[MAC],
			windows_shell: "auto",
			agent_limits: { memory_mode: "gentle", memory_cap_gib: null, cores: null },
			pictures: filledPictures(null),
		});
		expect(await within(await section("Mac")).findByText("Saved")).toBeInTheDocument();
		expect(await mode("Mac")).toHaveTextContent("Ask first");
		const { entities } = await source.snapshot();
		expect(entities).toContainEqual({
			entity: "device_settings",
			device: "dev-mac",
			default_permission: "ask",
			workspace_network: null,
			workspace_pool: null,
			auto_settle_days: 5,
			snooze_at_limit: false,
			continue_claude_at_limit: false,
			continue_codex_at_limit: false,
			claude_effort: null,
			codex_effort: null,
			claude_compact_at: 0,
			codex_compact_at: 0,
			placement: "normal",
			...CLI_UPDATES[MAC],
			cursor_usage: false,
			keep_awake: "charger",
			idle_release_minutes: 60,
			memory_items: 256,
			history_mib: 256,
			claude_setup_token: false,
			shell_integration: true,
			read_other_agents: true,
			every_project: false,
			missing_access: "ask",
			claude_artifacts: true,
			dispatcher_acts: true,
			chat_gap_minutes: 30,
			reset_notice_hours: 24,
			unmarked_work: "left_running",
			actions: DEFAULT_ACTION_SETTINGS,
			run_gates: {
				every_seconds: 60,
				muted: [],
				phones_approve: true,
				finished_minutes: 60,
				manual_jobs: "blocking",
				pipeline_days: 7,
				start_approved: true,
			},
			gitlab: DEFAULT_GITLAB_SETTINGS,
			workflow_quiet_minutes: 60,
			worktrees: { folder: DEFAULT_WORKTREES_FOLDER, remove_settled: false },
			agent_guidance: true,
			chatgpt_sessions: true,
			fetch_worktrees: true,
			remembered_addresses: { days: 30, count: 8 },
			move_limits: DEFAULT_MOVE_LIMITS,
			repeat_alert_minutes: 10,
			notify: NOTIFY_DEFAULTS,
			routing: ROUTING_DEFAULTS,
			gitlab_containers: DEFAULT_CONTAINER_TOKENS,
			saved_files: SAVED_FILES_DEFAULTS,
			attachment_days: 90,
			clean_up: CLEAN_UP_DEFAULTS,
			checkout_folder: null,
			reset_notes: [],
			skill_library: null,
			network: {},
			local_models: LOCAL_MODELS[MAC],
			test_hosts: MOCK_TEST_HOST_SETTINGS[MAC],
			windows_shell: "auto",
			agent_limits: { memory_mode: "gentle", memory_cap_gib: null, cores: null },
			pictures: filledPictures(null),
		});
	});

	it("asks before Auto becomes the default the first time", async () => {
		const { source } = await renderDevice("link-devbox");
		const save = vi.spyOn(source, "setDeviceSettings");
		await pick("devbox", "Auto");
		const dialog = await screen.findByRole("alertdialog");
		expect(dialog).toHaveTextContent("Use Auto mode?");
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(save).not.toHaveBeenCalled();

		await pick("devbox", "Auto");
		fireEvent.click(
			within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Use Auto" })
		);
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({ device: "dev-devbox", default_permission: "auto" })
			)
		);
	});

	it("keeps a device's workspace defaults when the mode changes", async () => {
		const { source } = await renderDevice("link-devbox");
		const save = vi.spyOn(source, "setDeviceSettings");
		await pick("devbox", "Ask first");

		expect(save).toHaveBeenCalledWith({
			device: "dev-devbox",
			default_permission: "ask",
			workspace_network: "agentbr0",
			workspace_pool: "agents",
			auto_settle_days: 5,
			snooze_at_limit: false,
			continue_claude_at_limit: false,
			continue_codex_at_limit: false,
			claude_effort: null,
			codex_effort: null,
			claude_compact_at: 0,
			codex_compact_at: 0,
			placement: "normal",
			...CLI_UPDATES[DEVBOX],
			cursor_usage: false,
			keep_awake: "charger",
			idle_release_minutes: 60,
			memory_items: 256,
			history_mib: 256,
			claude_setup_token: true,
			shell_integration: true,
			read_other_agents: true,
			every_project: false,
			missing_access: "ask",
			claude_artifacts: true,
			dispatcher_acts: true,
			chat_gap_minutes: 30,
			reset_notice_hours: 24,
			unmarked_work: "left_running",
			actions: DEFAULT_ACTION_SETTINGS,
			run_gates: {
				every_seconds: 60,
				muted: [],
				phones_approve: true,
				finished_minutes: 60,
				manual_jobs: "blocking",
				pipeline_days: 7,
				start_approved: true,
			},
			gitlab: DEFAULT_GITLAB_SETTINGS,
			workflow_quiet_minutes: 60,
			worktrees: { folder: DEFAULT_WORKTREES_FOLDER, remove_settled: false },
			agent_guidance: true,
			chatgpt_sessions: true,
			fetch_worktrees: true,
			remembered_addresses: { days: 30, count: 8 },
			move_limits: DEFAULT_MOVE_LIMITS,
			repeat_alert_minutes: 10,
			notify: NOTIFY_DEFAULTS,
			routing: ROUTING_DEFAULTS,
			gitlab_containers: DEFAULT_CONTAINER_TOKENS,
			saved_files: SAVED_FILES_DEFAULTS,
			attachment_days: 90,
			clean_up: CLEAN_UP_DEFAULTS,
			checkout_folder: null,
			reset_notes: [],
			skill_library: null,
			network: {},
			local_models: LOCAL_MODELS[DEVBOX],
			test_hosts: MOCK_TEST_HOST_SETTINGS[DEVBOX],
			windows_shell: "auto",
			agent_limits: { memory_mode: "gentle", memory_cap_gib: null, cores: null },
			pictures: filledPictures(null),
		});
	});

	it("says why it didn't save and shows the mode the device still has", async () => {
		const { source } = await renderDevice("link-mac");
		vi.spyOn(source, "setDeviceSettings").mockResolvedValue({
			status: "error",
			error: { kind: "failed", message: "maxd couldn't write its settings" },
		});
		await pick("Mac", "Plan only");

		expect(
			await within(await section("Mac")).findByText("maxd couldn't write its settings")
		).toBeInTheDocument();
		expect(await mode("Mac")).toHaveTextContent("Auto");
	});

	it("saves where each vendor's agents compact", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const mac = await section("Mac");
		expect(
			within(mac).getByRole("combobox", { name: "Codex compacts at, Model's own" })
		).toBeInTheDocument();
		await choose(
			within(mac).getByRole("combobox", { name: "Claude Code compacts at, Model's own" }),
			"200k"
		);

		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({ claude_compact_at: 200_000, codex_compact_at: 0 })
			)
		);
		expect(
			await within(mac).findByRole("combobox", { name: "Claude Code compacts at, 200k" })
		).toBeInTheDocument();
	});

	it("saves a point you type after Custom…, and offers it after", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const mac = await section("Mac");
		await choose(
			within(mac).getByRole("combobox", { name: "Codex compacts at, Model's own" }),
			"Custom…"
		);
		const dialog = await screen.findByRole("dialog", { name: "Codex compacts at" });
		expect(save).not.toHaveBeenCalled();
		fireEvent.change(within(dialog).getByRole("textbox", { name: "Tokens" }), {
			target: { value: "400k" },
		});
		fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({ claude_compact_at: 0, codex_compact_at: 400_000 })
			)
		);
		expect(
			await within(mac).findByRole("combobox", { name: "Codex compacts at, 400k" })
		).toBeInTheDocument();
	});

	it("keeps the folder moves make checkouts in, and goes back to the default", async () => {
		const { source } = await renderDevice("link-devbox");
		const save = vi.spyOn(source, "setDeviceSettings");
		const card = within(await deviceCard("Files", "New checkouts on devbox"));
		const field = card.getByRole("textbox", { name: "Folder for new checkouts" });
		expect(field).toHaveValue("");
		const form = field.closest("form");
		if (!form) throw new Error("the field has a form of its own");
		expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();
		fireEvent.change(field, { target: { value: " ~/code " } });
		fireEvent.click(within(form).getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ checkout_folder: "~/code" })
			)
		);
		await waitFor(() => expect(field).toHaveValue("~/code"));
		fireEvent.click(within(form).getByRole("button", { name: "Reset to default" }));
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ checkout_folder: null })
			)
		);
	});

	it("can't change a device that isn't connected", async () => {
		await renderDevice("link-devbox", "tailscale_off");
		expect(await mode("devbox")).toBeDisabled();
		// The top of the tab says why once.
		expect(
			screen.getByText("These are its last settings. You can change them once it's back.")
		).toBeInTheDocument();
		// Each row still says what it does.
		expect(
			within(await section("devbox")).getByText(/^New agents here start in this mode/)
		).toBeInTheDocument();
	});

	it("shows the network and pool new workspaces get", async () => {
		await renderDevice("link-devbox");
		const section = await workspace("devbox");
		expect(
			within(section).getByRole("combobox", { name: "Network, agentbr0" })
		).toBeInTheDocument();
		expect(
			within(section).getByRole("combobox", { name: "Storage pool, agents" })
		).toBeInTheDocument();
	});

	it("saves a new network and keeps the mode and pool", async () => {
		const { source } = await renderDevice("link-devbox", "connected", twoOfEach);
		const save = vi.spyOn(source, "setDeviceSettings");
		const section = await workspace("devbox");
		await choose(within(section).getByRole("combobox", { name: /^Network,/ }), "incusbr-lab");

		expect(save).toHaveBeenCalledWith({
			device: "dev-devbox",
			default_permission: "full_access",
			workspace_network: "incusbr-lab",
			workspace_pool: "agents",
			auto_settle_days: 5,
			snooze_at_limit: false,
			continue_claude_at_limit: false,
			continue_codex_at_limit: false,
			claude_effort: null,
			codex_effort: null,
			claude_compact_at: 0,
			codex_compact_at: 0,
			placement: "normal",
			...CLI_UPDATES[DEVBOX],
			cursor_usage: false,
			keep_awake: "charger",
			idle_release_minutes: 60,
			memory_items: 256,
			history_mib: 256,
			claude_setup_token: true,
			shell_integration: true,
			read_other_agents: true,
			every_project: false,
			missing_access: "ask",
			claude_artifacts: true,
			dispatcher_acts: true,
			chat_gap_minutes: 30,
			reset_notice_hours: 24,
			unmarked_work: "left_running",
			actions: DEFAULT_ACTION_SETTINGS,
			run_gates: {
				every_seconds: 60,
				muted: [],
				phones_approve: true,
				finished_minutes: 60,
				manual_jobs: "blocking",
				pipeline_days: 7,
				start_approved: true,
			},
			gitlab: DEFAULT_GITLAB_SETTINGS,
			workflow_quiet_minutes: 60,
			worktrees: { folder: DEFAULT_WORKTREES_FOLDER, remove_settled: false },
			agent_guidance: true,
			chatgpt_sessions: true,
			fetch_worktrees: true,
			remembered_addresses: { days: 30, count: 8 },
			move_limits: DEFAULT_MOVE_LIMITS,
			repeat_alert_minutes: 10,
			notify: NOTIFY_DEFAULTS,
			routing: ROUTING_DEFAULTS,
			gitlab_containers: DEFAULT_CONTAINER_TOKENS,
			saved_files: SAVED_FILES_DEFAULTS,
			attachment_days: 90,
			clean_up: CLEAN_UP_DEFAULTS,
			checkout_folder: null,
			reset_notes: [],
			skill_library: null,
			network: {},
			local_models: LOCAL_MODELS[DEVBOX],
			test_hosts: MOCK_TEST_HOST_SETTINGS[DEVBOX],
			windows_shell: "auto",
			agent_limits: { memory_mode: "gentle", memory_cap_gib: null, cores: null },
			pictures: filledPictures(null),
		});
		expect(await within(section).findByText("Saved")).toBeInTheDocument();
	});

	it("saves a new pool and keeps the network", async () => {
		const { source } = await renderDevice("link-devbox", "connected", twoOfEach);
		const save = vi.spyOn(source, "setDeviceSettings");
		const section = await workspace("devbox");
		await choose(within(section).getByRole("combobox", { name: /^Storage pool,/ }), "fast");

		expect(save).toHaveBeenCalledWith({
			device: "dev-devbox",
			default_permission: "full_access",
			workspace_network: "agentbr0",
			workspace_pool: "fast",
			auto_settle_days: 5,
			snooze_at_limit: false,
			continue_claude_at_limit: false,
			continue_codex_at_limit: false,
			claude_effort: null,
			codex_effort: null,
			claude_compact_at: 0,
			codex_compact_at: 0,
			placement: "normal",
			...CLI_UPDATES[DEVBOX],
			cursor_usage: false,
			keep_awake: "charger",
			idle_release_minutes: 60,
			memory_items: 256,
			history_mib: 256,
			claude_setup_token: true,
			shell_integration: true,
			read_other_agents: true,
			every_project: false,
			missing_access: "ask",
			claude_artifacts: true,
			dispatcher_acts: true,
			chat_gap_minutes: 30,
			reset_notice_hours: 24,
			unmarked_work: "left_running",
			actions: DEFAULT_ACTION_SETTINGS,
			run_gates: {
				every_seconds: 60,
				muted: [],
				phones_approve: true,
				finished_minutes: 60,
				manual_jobs: "blocking",
				pipeline_days: 7,
				start_approved: true,
			},
			gitlab: DEFAULT_GITLAB_SETTINGS,
			workflow_quiet_minutes: 60,
			worktrees: { folder: DEFAULT_WORKTREES_FOLDER, remove_settled: false },
			agent_guidance: true,
			chatgpt_sessions: true,
			fetch_worktrees: true,
			remembered_addresses: { days: 30, count: 8 },
			move_limits: DEFAULT_MOVE_LIMITS,
			repeat_alert_minutes: 10,
			notify: NOTIFY_DEFAULTS,
			routing: ROUTING_DEFAULTS,
			gitlab_containers: DEFAULT_CONTAINER_TOKENS,
			saved_files: SAVED_FILES_DEFAULTS,
			attachment_days: 90,
			clean_up: CLEAN_UP_DEFAULTS,
			checkout_folder: null,
			reset_notes: [],
			skill_library: null,
			network: {},
			local_models: LOCAL_MODELS[DEVBOX],
			test_hosts: MOCK_TEST_HOST_SETTINGS[DEVBOX],
			windows_shell: "auto",
			agent_limits: { memory_mode: "gentle", memory_cap_gib: null, cores: null },
			pictures: filledPictures(null),
		});
	});

	it("shows when idle agents settle and whether they snooze at the limit", async () => {
		await renderDevice("link-mac");
		expect(
			within(await settling("Mac")).getByRole("textbox", { name: "Auto-settle after" })
		).toHaveValue("5");
		expect(
			within(await limits("Mac")).getByRole("switch", { name: "Snooze at the limit" })
		).not.toBeChecked();
	});

	it("saves new days once you leave the field, keeping the rest", async () => {
		const { source } = await renderDevice("link-devbox");
		const save = vi.spyOn(source, "setDeviceSettings");
		const section = await settling("devbox");
		const days = within(section).getByRole("textbox", { name: "Auto-settle after" });
		fireEvent.change(days, { target: { value: "1" } });
		fireEvent.change(days, { target: { value: "14" } });
		expect(save).not.toHaveBeenCalled();
		fireEvent.blur(days);

		expect(save).toHaveBeenCalledExactlyOnceWith({
			device: "dev-devbox",
			default_permission: "full_access",
			workspace_network: "agentbr0",
			workspace_pool: "agents",
			auto_settle_days: 14,
			snooze_at_limit: false,
			continue_claude_at_limit: false,
			continue_codex_at_limit: false,
			claude_effort: null,
			codex_effort: null,
			claude_compact_at: 0,
			codex_compact_at: 0,
			placement: "normal",
			...CLI_UPDATES[DEVBOX],
			cursor_usage: false,
			keep_awake: "charger",
			idle_release_minutes: 60,
			memory_items: 256,
			history_mib: 256,
			claude_setup_token: true,
			shell_integration: true,
			read_other_agents: true,
			every_project: false,
			missing_access: "ask",
			claude_artifacts: true,
			dispatcher_acts: true,
			chat_gap_minutes: 30,
			reset_notice_hours: 24,
			unmarked_work: "left_running",
			actions: DEFAULT_ACTION_SETTINGS,
			run_gates: {
				every_seconds: 60,
				muted: [],
				phones_approve: true,
				finished_minutes: 60,
				manual_jobs: "blocking",
				pipeline_days: 7,
				start_approved: true,
			},
			gitlab: DEFAULT_GITLAB_SETTINGS,
			workflow_quiet_minutes: 60,
			worktrees: { folder: DEFAULT_WORKTREES_FOLDER, remove_settled: false },
			agent_guidance: true,
			chatgpt_sessions: true,
			fetch_worktrees: true,
			remembered_addresses: { days: 30, count: 8 },
			move_limits: DEFAULT_MOVE_LIMITS,
			repeat_alert_minutes: 10,
			notify: NOTIFY_DEFAULTS,
			routing: ROUTING_DEFAULTS,
			gitlab_containers: DEFAULT_CONTAINER_TOKENS,
			saved_files: SAVED_FILES_DEFAULTS,
			attachment_days: 90,
			clean_up: CLEAN_UP_DEFAULTS,
			checkout_folder: null,
			reset_notes: [],
			skill_library: null,
			network: {},
			local_models: LOCAL_MODELS[DEVBOX],
			test_hosts: MOCK_TEST_HOST_SETTINGS[DEVBOX],
			windows_shell: "auto",
			agent_limits: { memory_mode: "gentle", memory_cap_gib: null, cores: null },
			pictures: filledPictures(null),
		});
		expect(await within(section).findByText("Saved")).toBeInTheDocument();
		expect(days).toHaveValue("14");
	});

	it("says how a save went beside the setting it changed, for a moment", async () => {
		await renderDevice("link-devbox");
		const region = await limits("devbox");
		const row = (name: string) =>
			region.querySelector<HTMLElement>(`[data-setting="${name}"]`)!;
		vi.useFakeTimers({ shouldAdvanceTime: true });
		fireEvent.click(within(region).getByRole("switch", { name: "Snooze at the limit" }));
		expect(await within(row("Snooze at the limit")).findByText("Saved")).toBeInTheDocument();
		expect(within(row("Codex agents continue")).queryByRole("status")).toBeNull();
		act(() => vi.advanceTimersByTime(HELD_MS));
		expect(within(region).queryByText("Saved")).toBeNull();
	});

	it("takes 0 for never, on Enter", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const days = within(await settling("Mac")).getByRole("textbox", {
			name: "Auto-settle after",
		});
		fireEvent.change(days, { target: { value: "0" } });
		fireEvent.keyDown(days, { key: "Enter" });
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ auto_settle_days: 0 }));
	});

	it("says why it won't take days past 90, and keeps them to correct", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const section = await settling("Mac");
		const days = within(section).getByRole("textbox", { name: "Auto-settle after" });
		fireEvent.change(days, { target: { value: "120" } });
		fireEvent.blur(days);

		expect(save).not.toHaveBeenCalled();
		expect(within(section).getByText("Type 0 to 90 days.")).toBeInTheDocument();
		expect(days).toHaveValue("120");
		expect(days).toBeInvalid();
	});

	it("saves when a workflow run goes quiet, a typed period too, and resets it", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const section = await deviceCard("Agents", "Workflow runs on Mac");
		const reset = within(section).getByRole("button", { name: "Reset to default" });
		expect(reset).toBeDisabled();
		const quiet = () =>
			within(section).getByRole("combobox", { name: /^Show a run as quiet after,/ });
		await choose(quiet(), "3 hours");
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({ workflow_quiet_minutes: 180 })
			)
		);

		await choose(quiet(), "Custom…");
		const typed = within(section).getByRole("textbox", { name: "Show a run as quiet after" });
		fireEvent.change(typed, { target: { value: "45" } });
		fireEvent.keyDown(typed, { key: "Enter" });
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ workflow_quiet_minutes: 45 })
			)
		);

		await waitFor(() =>
			expect(within(section).getByRole("button", { name: "Reset to default" })).toBeEnabled()
		);
		fireEvent.click(within(section).getByRole("button", { name: "Reset to default" }));
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ workflow_quiet_minutes: 60 })
			)
		);
	});

	it("saves the room an agent that moves here needs", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const room = within(await deviceCard("Agents", "Room for agents that move to Mac"));
		await choose(
			room.getByRole("combobox", { name: /^Memory for a moved agent,/ }),
			"At least 8 GB free"
		);
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({
					move_limits: { ...DEFAULT_MOVE_LIMITS, memory_gb: 8 },
				})
			)
		);
	});
	it("saves how long a repeated alert stays quiet, a typed period too, and resets it", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const section = await deviceCard("Agents", "Repeated alerts on Mac");
		expect(within(section).getByText("10 minutes by default")).toBeInTheDocument();
		const reset = within(section).getByRole("button", { name: "Reset to default" });
		expect(reset).toBeDisabled();
		const repeat = () =>
			within(section).getByRole("combobox", {
				name: /^Skip an alert that repeats within,/,
			});
		await choose(repeat(), "Off");
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(expect.objectContaining({ repeat_alert_minutes: 0 }))
		);

		await choose(repeat(), "Custom…");
		const typed = within(section).getByRole("textbox", {
			name: "Skip an alert that repeats within",
		});
		fireEvent.change(typed, { target: { value: "20" } });
		fireEvent.keyDown(typed, { key: "Enter" });
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ repeat_alert_minutes: 20 })
			)
		);

		await waitFor(() =>
			expect(within(section).getByRole("button", { name: "Reset to default" })).toBeEnabled()
		);
		fireEvent.click(within(section).getByRole("button", { name: "Reset to default" }));
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ repeat_alert_minutes: 10 })
			)
		);
	});

	it("saves snoozing at the limit", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const section = await limits("Mac");
		fireEvent.click(within(section).getByRole("switch", { name: "Snooze at the limit" }));

		expect(save).toHaveBeenCalledWith({
			device: "dev-mac",
			default_permission: "auto",
			workspace_network: null,
			workspace_pool: null,
			auto_settle_days: 5,
			snooze_at_limit: true,
			continue_claude_at_limit: false,
			continue_codex_at_limit: false,
			claude_effort: null,
			codex_effort: null,
			claude_compact_at: 0,
			codex_compact_at: 0,
			placement: "normal",
			...CLI_UPDATES[MAC],
			cursor_usage: false,
			keep_awake: "charger",
			idle_release_minutes: 60,
			memory_items: 256,
			history_mib: 256,
			claude_setup_token: false,
			shell_integration: true,
			read_other_agents: true,
			every_project: false,
			missing_access: "ask",
			claude_artifacts: true,
			dispatcher_acts: true,
			chat_gap_minutes: 30,
			reset_notice_hours: 24,
			unmarked_work: "left_running",
			actions: DEFAULT_ACTION_SETTINGS,
			run_gates: {
				every_seconds: 60,
				muted: [],
				phones_approve: true,
				finished_minutes: 60,
				manual_jobs: "blocking",
				pipeline_days: 7,
				start_approved: true,
			},
			gitlab: DEFAULT_GITLAB_SETTINGS,
			workflow_quiet_minutes: 60,
			worktrees: { folder: DEFAULT_WORKTREES_FOLDER, remove_settled: false },
			agent_guidance: true,
			chatgpt_sessions: true,
			fetch_worktrees: true,
			remembered_addresses: { days: 30, count: 8 },
			move_limits: DEFAULT_MOVE_LIMITS,
			repeat_alert_minutes: 10,
			notify: NOTIFY_DEFAULTS,
			routing: ROUTING_DEFAULTS,
			gitlab_containers: DEFAULT_CONTAINER_TOKENS,
			saved_files: SAVED_FILES_DEFAULTS,
			attachment_days: 90,
			clean_up: CLEAN_UP_DEFAULTS,
			checkout_folder: null,
			reset_notes: [],
			skill_library: null,
			network: {},
			local_models: LOCAL_MODELS[MAC],
			test_hosts: MOCK_TEST_HOST_SETTINGS[MAC],
			windows_shell: "auto",
			agent_limits: { memory_mode: "gentle", memory_cap_gib: null, cores: null },
			pictures: filledPictures(null),
		});
		expect(await within(section).findByText("Saved")).toBeInTheDocument();
		expect(within(section).getByRole("switch", { name: "Snooze at the limit" })).toBeChecked();
	});

	it("asks for a newer maxd before it changes when agents settle and snooze", async () => {
		await renderDevice("link-devbox", "connected", oldMaxd);
		const old = "devbox's maxd is too old for these. Update it first.";
		const days = within(await settling("devbox"));
		expect(days.getByRole("textbox", { name: "Auto-settle after" })).toBeDisabled();
		expect(days.getByText(old)).toBeInTheDocument();
		const snooze = within(await limits("devbox"));
		expect(snooze.getByRole("switch", { name: "Snooze at the limit" })).toHaveAttribute(
			"aria-disabled",
			"true"
		);
		expect(snooze.getByText(old)).toBeInTheDocument();
		expect(await mode("devbox")).toBeEnabled();
	});

	it("can't change when agents settle on a device that isn't connected", async () => {
		await renderDevice("link-devbox", "tailscale_off");
		const section = await settling("devbox");
		expect(within(section).getByRole("textbox", { name: "Auto-settle after" })).toBeDisabled();
		expect(within(section).getByRole("button", { name: "Waiting" })).toBeDisabled();
		expect(within(section).queryByText("Connect to devbox to change it.")).toBeNull();
	});

	it("turns Cursor usage on from the Mac", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const region = await settingsCard("Cursor usage");
		expect(
			within(region).getByText(/reads the Cursor CLI's saved login from the Keychain/)
		).toBeInTheDocument();
		const toggle = within(region).getByRole("switch", { name: "Enable Cursor usage on Mac" });
		expect(toggle).not.toBeChecked();
		fireEvent.click(toggle);

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				cursor_usage: true,
				skill_library: null,
				snooze_at_limit: false,
				continue_claude_at_limit: false,
				continue_codex_at_limit: false,
				claude_effort: null,
				codex_effort: null,
				claude_compact_at: 0,
				codex_compact_at: 0,
			})
		);
		expect(await within(region).findByText("Saved")).toBeInTheDocument();
		expect(
			within(region).getByRole("switch", { name: "Enable Cursor usage on Mac" })
		).toBeChecked();
	});

	it("offers Cursor usage on a Mac and a Linux device that reads it, saying where", async () => {
		await renderDevice("link-devbox");
		const region = await settingsCard("Cursor usage");
		expect(
			within(region).getByRole("switch", { name: "Enable Cursor usage on Mac" })
		).toBeVisible();
		expect(
			within(region).getByRole("switch", { name: "Enable Cursor usage on devbox" })
		).toBeVisible();
		expect(
			within(region).getByText(/from the CLI's auth\.json file on Linux and Windows/)
		).toBeInTheDocument();
		expect(within(region).getByText("Off by default. One device covers the whole account"));
	});

	it("leaves out a device whose maxd can't read Cursor's login", async () => {
		await renderDevice("link-devbox", "connected", devboxAs("linux", FCM_SINCE - 1));
		const region = await settingsCard("Cursor usage");
		expect(
			within(region).queryByRole("switch", { name: "Enable Cursor usage on devbox" })
		).toBeNull();
		expect(
			within(region).getByText(/reads the Cursor CLI's saved login from the Keychain, and/)
		).toBeInTheDocument();
		expect(within(region).getByText("Off by default. One Mac covers the whole account"));
	});

	it("has no workspace settings for a device without Incus", async () => {
		await renderDevice("link-mac");
		await openDeviceTab("Mac", "Resources");
		expect(screen.queryByRole("region", { name: "Workspace settings for Mac" })).toBeNull();
	});
});

describe("keep awake", () => {
	const sleep = (name: string) => deviceCard("Resources", `Sleep settings for ${name}`);
	const keepAwake = async (name: string) =>
		within(await sleep(name)).getByRole("combobox", { name: /^Keep awake,/ });

	// The mock source with these changes to each entity.
	const changed =
		(change: (entity: Entity) => Entity) =>
		(source: DataSource): DataSource => ({
			...source,
			snapshot: async () => {
				const snapshot = await source.snapshot();
				return { ...snapshot, entities: snapshot.entities.map(change) };
			},
		});

	it("reads On the charger by default, with why it matters", async () => {
		await renderDevice("link-mac");
		expect(await keepAwake("Mac")).toHaveTextContent("On the charger");
		const region = await sleep("Mac");
		expect(within(region).getByText("Keep this Mac awake")).toBeInTheDocument();
		expect(
			within(region).getByText(
				"A sleeping Mac stops maxd, so your phone, webhooks and scheduled tasks can't reach it. The display still turns off. Closing the lid still sleeps the Mac."
			)
		).toBeInTheDocument();
	});

	it("reads On the charger for a maxd from before the setting", async () => {
		const old = changed((e) => {
			if (e.entity !== "device_settings") return e;
			const rest = { ...e };
			delete rest.keep_awake;
			return rest;
		});
		await renderDevice("link-mac", "connected", old);
		expect(await keepAwake("Mac")).toHaveTextContent("On the charger");
	});

	it("saves a change, keeping the other settings", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		await choose(await keepAwake("Mac"), "Always");

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				keep_awake: "always",
				default_permission: "auto",
				cursor_usage: false,
			})
		);
		const region = await sleep("Mac");
		expect(await within(region).findByText("Saved")).toBeInTheDocument();
		expect(await keepAwake("Mac")).toHaveTextContent("Always");
	});

	it("shows each option's whole description", async () => {
		await renderDevice("link-mac");
		fireEvent.click(await keepAwake("Mac"));
		for (const text of [
			"Awake whenever it's plugged in. On battery, only while an agent is working.",
			"Awake whenever maxd runs, on battery too. A Mac left unplugged runs until its battery is low.",
			"Awake only while an agent on this Mac is working.",
			"MaxHQ never keeps this Mac awake, even while an agent works.",
		]) {
			expect(await screen.findByText(text)).not.toHaveClass("truncate");
		}
	});

	it("shows on a Linux device whose maxd holds it awake, worded for it", async () => {
		await renderDevice("link-devbox");
		expect(await keepAwake("devbox")).toHaveTextContent("On the charger");
		const region = await sleep("devbox");
		expect(within(region).getByText("Keep this computer awake")).toBeInTheDocument();
		fireEvent.click(await keepAwake("devbox"));
		expect(
			await screen.findByText(
				"Awake whenever it's plugged in, as a computer with no battery always is. On battery, only while an agent is working."
			)
		).toBeInTheDocument();
	});

	it("words a Windows device as a PC", async () => {
		await renderDevice("link-devbox", "connected", devboxAs("windows", FCM_SINCE));
		const region = await sleep("devbox");
		expect(within(region).getByText("Keep this PC awake")).toBeInTheDocument();
	});

	it("hides on a Linux device whose maxd is older than the port", async () => {
		await renderDevice("link-devbox", "connected", devboxAs("linux", FCM_SINCE - 1));
		await openDeviceTab("devbox", "Resources");
		expect(screen.queryByRole("region", { name: "Sleep settings for devbox" })).toBeNull();
	});

	it("can't change on a Mac that isn't connected", async () => {
		const mac = changed((e) =>
			e.entity === "device" && e.id === "dev-devbox" ? { ...e, os: "macos" } : e
		);
		await renderDevice("link-devbox", "tailscale_off", mac);
		expect(await keepAwake("devbox")).toBeDisabled();
		const region = await sleep("devbox");
		expect(within(region).queryByText("Connect to devbox to change it.")).toBeNull();
	});
});

describe("idle agents", () => {
	const idle = (name: string) => deviceCard("Resources", `Idle agents on ${name}`);
	const after = async (name: string) =>
		within(await idle(name)).getByRole("combobox", { name: /^Stop idle CLIs after,/ });

	// The mock source with devbox's maxd from before the setting.
	const before = (source: DataSource): DataSource => ({
		...source,
		snapshot: async () => {
			const snapshot = await source.snapshot();
			const entities = snapshot.entities.map((e): Entity => {
				if (e.entity !== "device_settings" || e.device !== "dev-devbox") return e;
				const rest = { ...e };
				delete rest.idle_release_minutes;
				return rest;
			});
			return { ...snapshot, entities };
		},
	});

	it("reads 1 hour by default, with what it frees", async () => {
		await renderDevice("link-devbox");
		expect(await after("devbox")).toHaveTextContent("1 hour");
		expect(
			within(await idle("devbox")).getByText(
				"maxd stops the CLI of an agent idle this long to free its memory. The agent stays as it is and starts again with your next message. Under memory pressure MaxHQ uses 10 minutes."
			)
		).toBeInTheDocument();
	});

	it("saves Never, keeping the other settings", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		await choose(await after("Mac"), "Never");

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				idle_release_minutes: 0,
				keep_awake: "charger",
				default_permission: "auto",
			})
		);
		expect(await within(await idle("Mac")).findByText("Saved")).toBeInTheDocument();
		expect(await after("Mac")).toHaveTextContent("Never");
	});

	it("can't change on a maxd from before the setting", async () => {
		await renderDevice("link-devbox", "connected", before);
		expect(await after("devbox")).toBeDisabled();
		expect(
			within(await idle("devbox")).getByText(
				"devbox's maxd is too old for this. Update it first."
			)
		).toBeInTheDocument();
	});
});

describe("the ChatGPT app's Codex sessions", () => {
	const name = "Show project chats from the ChatGPT app";

	it("show until you turn them off", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const region = await deviceCard("Agents", "Sessions outside MaxHQ on Mac");
		expect(within(region).getByRole("switch", { name })).toBeChecked();
		fireEvent.click(within(region).getByRole("switch", { name }));
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(expect.objectContaining({ chatgpt_sessions: false }))
		);
	});

	it("have no switch on a Linux device", async () => {
		await renderDevice("link-devbox");
		await settling("devbox");
		expect(screen.queryByRole("switch", { name })).toBeNull();
	});
});

describe("the guidance on replies", () => {
	const guidance = async (name: string) =>
		within(await deviceCard("Agents", `Replies on ${name}`)).getByRole("switch", {
			name: "Tell new agents what you can click",
		});

	it("is on, says what it costs, and turns off", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		expect(await guidance("Mac")).toBeChecked();
		expect(screen.getByText(/about 100 tokens to each conversation/)).toBeInTheDocument();
		fireEvent.click(await guidance("Mac"));
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(expect.objectContaining({ agent_guidance: false }))
		);
	});

	it("asks to update a maxd from before it", async () => {
		await renderDevice("link-devbox", "connected", (source) => ({
			...source,
			snapshot: async () => {
				const snapshot = await source.snapshot();
				const entities = snapshot.entities.map((e): Entity => {
					if (e.entity !== "device_settings" || e.device !== "dev-devbox") return e;
					const rest = { ...e };
					delete rest.agent_guidance;
					return rest;
				});
				return { ...snapshot, entities };
			},
		}));
		expect(await guidance("devbox")).toHaveAttribute("aria-disabled", "true");
		expect(await guidance("devbox")).not.toBeChecked();
	});
});

describe("usage limits", () => {
	const claude = async (name: string) =>
		within(await limits(name)).getByRole("switch", {
			name: "Claude Code agents continue after the limit",
		});
	const codex = async (name: string) =>
		within(await limits(name)).getByRole("switch", {
			name: "Codex agents continue after the limit",
		});

	// The mock source with devbox's maxd from before the setting.
	const before = (source: DataSource): DataSource => ({
		...source,
		snapshot: async () => {
			const snapshot = await source.snapshot();
			const entities = snapshot.entities.map((e): Entity => {
				if (e.entity !== "device_settings" || e.device !== "dev-devbox") return e;
				const rest = { ...e };
				delete rest.continue_claude_at_limit;
				delete rest.continue_codex_at_limit;
				return rest;
			});
			return { ...snapshot, entities };
		},
	});

	it("is off by default for each vendor, with what it does", async () => {
		await renderDevice("link-devbox");
		expect(await claude("devbox")).not.toBeChecked();
		expect(await codex("devbox")).not.toBeChecked();
		expect(
			within(await limits("devbox")).getByText(
				"An agent that a usage limit stops mid-turn gets a message to carry on once the limit resets. This sets the default for agents here. Turn it on or off for one agent from its menu in the sidebar."
			)
		).toBeInTheDocument();
	});

	it("saves one vendor on, keeping the other settings", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		fireEvent.click(await claude("Mac"));

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				continue_claude_at_limit: true,
				continue_codex_at_limit: false,
				snooze_at_limit: false,
				default_permission: "auto",
			})
		);
		expect(await within(await limits("Mac")).findByText("Saved")).toBeInTheDocument();
		expect(await claude("Mac")).toBeChecked();
		expect(await codex("Mac")).not.toBeChecked();
	});

	it("saves Codex on its own", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		fireEvent.click(await codex("Mac"));

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				continue_claude_at_limit: false,
				continue_codex_at_limit: true,
			})
		);
	});

	it("can't change on a maxd from before the setting", async () => {
		await renderDevice("link-devbox", "connected", before);
		expect(await claude("devbox")).toHaveAttribute("aria-disabled", "true");
		expect(await codex("devbox")).toHaveAttribute("aria-disabled", "true");
		expect(
			within(await limits("devbox")).getAllByText(
				"devbox's maxd is too old for this. Update it first."
			)
		).toHaveLength(2);
	});

	it("can't change on a device that isn't connected", async () => {
		await renderDevice("link-devbox", "tailscale_off");
		expect(await claude("devbox")).toHaveAttribute("aria-disabled", "true");
		expect(
			within(await limits("devbox")).queryByText("Connect to devbox to change it.")
		).toBeNull();
	});
});

describe("the history each agent keeps", () => {
	const kept = (name: string) => deviceCard("Resources", `History on ${name}`);
	const items = async (name: string) =>
		within(await kept(name)).getByRole("combobox", {
			name: /^Recent items kept in memory per agent,/,
		});
	const history = async (name: string) =>
		within(await kept(name)).getByRole("combobox", { name: /^History kept per agent,/ });
	const warning = NO_LIMIT_WARNING;

	it("reads 256 items and 256 MB by default, with what each means", async () => {
		await renderDevice("link-devbox");
		expect(await items("devbox")).toHaveTextContent("256 items");
		expect(await history("devbox")).toHaveTextContent("256 MB");
		const region = await kept("devbox");
		expect(
			within(region).getByText(
				"maxd keeps this many of each agent's newest items in memory, and the rest on disk until a client scrolls back. More uses more memory per agent."
			)
		).toBeInTheDocument();
		expect(within(region).queryByText(warning)).toBeNull();
	});

	it("saves more items, keeping the other settings", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		await choose(await items("Mac"), "4,096 items");

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				memory_items: 4096,
				history_mib: 256,
				claude_setup_token: false,
				idle_release_minutes: 60,
			})
		);
		expect(await within(await kept("Mac")).findByText("Saved")).toBeInTheDocument();
		expect(await items("Mac")).toHaveTextContent("4,096 items");
	});

	it("saves No limit and says what it risks", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		await choose(await history("Mac"), "No limit");

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({ device: "dev-mac", history_mib: 0, memory_items: 256 })
		);
		expect(await history("Mac")).toHaveTextContent("No limit");
		expect(within(await kept("Mac")).getByText(warning)).toBeInTheDocument();
	});

	it("can't change on a device that isn't connected", async () => {
		await renderDevice("link-devbox", "tailscale_off");
		expect(await items("devbox")).toBeDisabled();
		expect(await history("devbox")).toBeDisabled();
		const region = await kept("devbox");
		expect(within(region).queryByText("Connect to devbox to change it.")).toBeNull();
	});
});

describe("pictures", () => {
	const pictures = (name: string) => deviceCard("Files", `Pictures on ${name}`);
	const fit = async (name: string) =>
		within(await pictures(name)).getByRole("switch", { name: "Fit pictures for agents" });
	const edge = async (name: string, vendor: string) =>
		within(await pictures(name)).getByRole("combobox", {
			name: new RegExp(`^Long edge for ${vendor},`),
		});
	const cap = async (name: string, vendor: string) =>
		within(await pictures(name)).getByRole("combobox", {
			name: new RegExp(`^Size cap for ${vendor},`),
		});

	// The mock source with devbox's maxd from before the setting.
	const before = (source: DataSource): DataSource => ({
		...source,
		snapshot: async () => {
			const snapshot = await source.snapshot();
			const entities = snapshot.entities.map((e): Entity =>
				e.entity === "device_link" && e.device === "dev-devbox"
					? { ...e, protocol: PICTURE_SETTINGS_SINCE - 1 }
					: e
			);
			return { ...snapshot, entities };
		},
	});

	it("fits by default at each vendor's own limits, and says what off risks", async () => {
		await renderDevice("link-devbox");
		expect(await fit("devbox")).toBeChecked();
		expect(await edge("devbox", "Claude Code")).toHaveTextContent("Default (2,576 px)");
		expect(await edge("devbox", "Codex")).toHaveTextContent("Default (2,048 px)");
		expect(await edge("devbox", "Local models")).toHaveTextContent("Default (2,000 px)");
		expect(await cap("devbox", "Cursor")).toHaveTextContent("Default (3.75 MB)");
		expect(
			within(await pictures("devbox")).getByText(
				/Off sends each picture as it came, and an agent may refuse a big one\./
			)
		).toBeInTheDocument();
	});

	it("saves a vendor's long edge, keeping the other settings", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		await choose(await edge("Mac", "Cursor"), "1,568 px");

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				memory_items: 256,
				pictures: expect.objectContaining({ fit: true, cursor: { long_edge: 1568 } }),
			})
		);
		expect(await within(await pictures("Mac")).findByText("Saved")).toBeInTheDocument();
		expect(await edge("Mac", "Cursor")).toHaveTextContent("1,568 px");
	});

	it("turns fitting off, which leaves the limits nothing to do", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		fireEvent.click(await fit("Mac"));

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({ pictures: expect.objectContaining({ fit: false }) })
		);
		await waitFor(async () => expect(await fit("Mac")).not.toBeChecked());
		expect(await edge("Mac", "Claude Code")).toBeDisabled();
	});

	it("can't change on a maxd from before the setting", async () => {
		await renderDevice("link-devbox", "connected", before);
		const toggle = await fit("devbox");
		expect(toggle).toHaveAttribute("aria-disabled", "true");
		expect(await edge("devbox", "Codex")).toBeDisabled();
		expect(
			within(await pictures("devbox")).getByText(
				"devbox's maxd is too old for these. Update it first."
			)
		).toBeInTheDocument();
	});
});

describe("agent limits", () => {
	const memory = (name: string) => deviceCard("Resources", `Memory on ${name}`);
	const modes = async (name: string) =>
		within(await memory(name)).getByRole("group", { name: "Memory mode" });
	const cap = async (name: string) =>
		within(await memory(name)).getByRole("combobox", { name: /^Also cap agents at,/ });
	const cores = async (name: string) =>
		within(await memory(name)).queryByRole("combobox", { name: /^Also cap agents' CPU at,/ });
	const pressed = async (name: string) =>
		within(await modes(name))
			.getAllByRole("button")
			.filter((button) => button.getAttribute("aria-pressed") === "true")
			.map((button) => button.textContent);

	it("reads Gentle and no cap by default, with what each does", async () => {
		await renderDevice("link-mac");
		expect(await pressed("Mac")).toEqual(["Gentle"]);
		expect(await cap("Mac")).toHaveTextContent("No cap");
		const region = await memory("Mac");
		expect(within(region).getByText("When Mac runs short of memory")).toBeInTheDocument();
		expect(
			within(region).getByText(
				"When the system warns, MaxHQ releases idle agents sooner and restarts big CLIs between turns. Running turns are never stopped."
			)
		).toBeInTheDocument();
		// A Mac can't hold a cap on cores.
		expect(await cores("Mac")).toBeNull();
	});

	it("shows what the agents use, how short memory is and who uses the most", async () => {
		await renderDevice("link-mac");
		const region = await memory("Mac");
		expect(within(region).getByText(/^Agents use /)).toBeInTheDocument();
		expect(within(region).getByText("Mac memory: Warning")).toBeInTheDocument();
		expect(within(region).getByRole("img", { name: "Memory by agent" })).toBeInTheDocument();
		const legend = within(region).getByRole("list", { name: "Legend" });
		expect(within(legend).getByText("Release checklist")).toBeInTheDocument();
		const top = within(region).getByRole("list", { name: "Agents that use the most" });
		const first = within(top).getAllByRole("listitem")[0];
		expect(first).toHaveTextContent("Release checklist");
		expect(first).toHaveTextContent("Growing");
		expect(screen.queryByTestId("agent-cap")).toBeNull();
	});

	it("says the idle time shortens under memory pressure, but not when Off", async () => {
		const { source } = await renderDevice("link-mac");
		const idle = await deviceCard("Resources", "Idle agents on Mac");
		expect(
			within(idle).getByText(/Under memory pressure MaxHQ uses 10 minutes\.$/)
		).toBeInTheDocument();

		vi.spyOn(source, "setDeviceSettings");
		fireEvent.click(within(await modes("Mac")).getByRole("button", { name: "Off" }));
		await waitFor(() => expect(within(idle).queryByText(/Under memory pressure/)).toBeNull());
	});

	it("saves Firm, keeping the cap and the other settings", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		fireEvent.click(within(await modes("Mac")).getByRole("button", { name: "Firm" }));

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				agent_limits: { memory_mode: "firm", memory_cap_gib: null, cores: null },
				memory_items: 256,
				idle_release_minutes: 60,
			})
		);
		expect(await within(await memory("Mac")).findByText("Saved")).toBeInTheDocument();
		expect(await pressed("Mac")).toEqual(["Firm"]);
	});

	it("saves a cap and marks it on the bar", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		await choose(await cap("Mac"), "16 GB");

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				agent_limits: { memory_mode: "gentle", memory_cap_gib: 16, cores: null },
			})
		);
		expect(await cap("Mac")).toHaveTextContent("16 GB");
		expect(await screen.findByTestId("agent-cap")).toHaveTextContent("16 GB");
	});

	it("offers a core cap on Linux, saying when its maxd can't hold one", async () => {
		const { source } = await renderDevice("link-devbox");
		const region = await memory("devbox");
		expect(await cores("devbox")).toHaveTextContent("No cap");
		expect(
			within(region).getByText("maxd's service needs cgroup delegation.")
		).toBeInTheDocument();
		expect(within(region).getByText("devbox memory: Normal")).toBeInTheDocument();

		const save = vi.spyOn(source, "setDeviceSettings");
		const picker = await cores("devbox");
		if (!picker) throw new Error("No core cap");
		fireEvent.click(picker);
		// devbox has 12 cores, so the caps stop below them.
		expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
			"No cap",
			"1 core",
			"2 cores",
			"4 cores",
			"8 cores",
		]);
		fireEvent.keyDown(picker, { key: "Escape" });
		await choose(picker, "4 cores");
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-devbox",
				agent_limits: { memory_mode: "gentle", memory_cap_gib: null, cores: 4 },
			})
		);
	});

	it("can't change on a maxd from before the limits", async () => {
		await renderDevice("link-devbox", "connected", devboxAs("linux", AGENT_LIMITS_SINCE - 1));
		for (const button of within(await modes("devbox")).getAllByRole("button"))
			expect(button).toBeDisabled();
		expect(await cap("devbox")).toBeDisabled();
		expect(await cores("devbox")).toBeDisabled();
		expect(
			within(await memory("devbox")).getAllByText(
				"devbox's maxd is too old for these. Update it first."
			)
		).toHaveLength(3);
		const idle = await deviceCard("Resources", "Idle agents on devbox");
		expect(within(idle).queryByText(/Under memory pressure/)).toBeNull();
	});

	it("can't change on a device that isn't connected", async () => {
		await renderDevice("link-devbox", "tailscale_off");
		expect(await cap("devbox")).toBeDisabled();
		for (const button of within(await modes("devbox")).getAllByRole("button"))
			expect(button).toBeDisabled();
	});
});

describe("terminals", () => {
	const terminals = (name: string) => deviceCard("Resources", `Terminals on ${name}`);
	const shell = async (name: string) =>
		within(await terminals(name)).getByRole("switch", { name: "Shell integration" });

	// The mock source with devbox's maxd from before the setting.
	const before = (source: DataSource): DataSource => ({
		...source,
		snapshot: async () => {
			const snapshot = await source.snapshot();
			const entities = snapshot.entities.map((e): Entity => {
				if (e.entity !== "device_settings" || e.device !== "dev-devbox") return e;
				const rest = { ...e };
				delete rest.shell_integration;
				return rest;
			});
			return { ...snapshot, entities };
		},
	});

	it("is on by default, with what it does", async () => {
		await renderDevice("link-devbox");
		expect(await shell("devbox")).toBeChecked();
		expect(
			within(await terminals("devbox")).getByText(/^MaxHQ adds hooks to zsh, bash and fish/)
		).toBeInTheDocument();
	});

	it("saves it off, keeping the other settings", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		fireEvent.click(await shell("Mac"));

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				shell_integration: false,
				memory_items: 256,
				default_permission: "auto",
			})
		);
		expect(await within(await terminals("Mac")).findByText("Saved")).toBeInTheDocument();
		expect(await shell("Mac")).not.toBeChecked();
	});

	it("can't change on a maxd from before the setting, which adds no hooks", async () => {
		await renderDevice("link-devbox", "connected", before);
		const toggle = await shell("devbox");
		expect(toggle).toHaveAttribute("aria-disabled", "true");
		expect(toggle).not.toBeChecked();
		expect(
			within(await terminals("devbox")).getByText(
				"devbox's maxd is too old for this. Update it first."
			)
		).toBeInTheDocument();
	});
});

describe("Windows shell", () => {
	const terminals = (name: string) => deviceCard("Resources", `Terminals on ${name}`);
	const picker = async (name: string) =>
		within(await terminals(name)).queryByRole("combobox", { name: /^Shell for terminals,/ });

	// The mock source with devbox as a Windows device whose maxd speaks `protocol`.
	const windows = (protocol: number) => devboxAs("windows", protocol);

	it("shows on a Windows device, Automatic by default, with what it does", async () => {
		await renderDevice("link-devbox", "connected", windows(WINDOWS_SHELL_SINCE));
		expect(await picker("devbox")).toHaveTextContent("Automatic");
		expect(
			within(await terminals("devbox")).getByText(/^The shell that ! commands/)
		).toBeInTheDocument();
	});

	it("names the shells Windows hooks into", async () => {
		await renderDevice("link-devbox", "connected", windows(WINDOWS_SHELL_SINCE));
		expect(
			within(await terminals("devbox")).getByText(
				/^MaxHQ adds hooks to Git Bash and PowerShell/
			)
		).toBeInTheDocument();
	});

	it("is found by Settings search on a Windows device only", async () => {
		await renderDevice("link-devbox", "connected", windows(WINDOWS_SHELL_SINCE));
		const dialog = await screen.findByRole("dialog", { name: "Settings" });
		fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search settings" }), {
			target: { value: "shell for terminals" },
		});
		const hits = within(dialog)
			.getAllByRole("button", { name: /Shell for terminals$/ })
			.map((button) => button.textContent);
		expect(hits).toEqual(["TerminalsShell for terminals"]);
	});

	it("saves the shell you pick, keeping the other settings", async () => {
		const { source } = await renderDevice(
			"link-devbox",
			"connected",
			windows(WINDOWS_SHELL_SINCE)
		);
		const save = vi.spyOn(source, "setDeviceSettings");
		const found = await picker("devbox");
		if (!found) throw new Error("No shell picker");
		await choose(found, "Comes with Windows");

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-devbox",
				windows_shell: "power_shell",
				shell_integration: true,
			})
		);
		expect(await within(await terminals("devbox")).findByText("Saved")).toBeInTheDocument();
		expect(await picker("devbox")).toHaveTextContent("Windows PowerShell 5.1");
	});

	it("stays hidden on a maxd from before the setting", async () => {
		await renderDevice("link-devbox", "connected", windows(WINDOWS_SHELL_SINCE - 1));
		await terminals("devbox");
		expect(await picker("devbox")).toBeNull();
	});

	it("stays hidden on other systems", async () => {
		await renderDevice("link-mac");
		await terminals("Mac");
		expect(await picker("Mac")).toBeNull();
		cleanup();
		await renderDevice("link-devbox");
		await terminals("devbox");
		expect(await picker("devbox")).toBeNull();
	});
});

describe("other agents", () => {
	const card = () => settingsCard("Other agents");
	const reads = async (name: string) =>
		within(await card()).getByRole("switch", {
			name: `Agents can read other agents on ${name}`,
		});

	// The mock source with devbox's maxd from before the setting.
	const before = (source: DataSource): DataSource => ({
		...source,
		snapshot: async () => {
			const snapshot = await source.snapshot();
			const entities = snapshot.entities.map((e): Entity => {
				if (e.entity !== "device_settings" || e.device !== "dev-devbox") return e;
				const rest = { ...e };
				delete rest.read_other_agents;
				return rest;
			});
			return { ...snapshot, entities };
		},
	});

	it("is on by default, and says what agents can see", async () => {
		await renderDevice("link-devbox");
		expect(await reads("devbox")).toBeChecked();
		expect(
			within(await card()).getByText(
				/^Any agent can list and read any other agent's conversation, which may hold code, paths and command output\./
			)
		).toBeInTheDocument();
		expect(
			within(await card()).getByText(
				"If a device may be compromised, remove it at the end of its page in the sidebar's Devices, which cuts its link on every device."
			)
		).toBeInTheDocument();
	});

	it("saves it off, keeping the other settings", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		fireEvent.click(await reads("Mac"));

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				read_other_agents: false,
				claude_artifacts: true,
				shell_integration: true,
				default_permission: "auto",
			})
		);
		expect(await within(await card()).findByText("Saved")).toBeInTheDocument();
		expect(await reads("Mac")).not.toBeChecked();
	});

	it("can't change on a maxd from before the setting", async () => {
		await renderDevice("link-devbox", "connected", before);
		const toggle = await reads("devbox");
		expect(toggle).toHaveAttribute("aria-disabled", "true");
		expect(toggle).not.toBeChecked();
		expect(
			within(await card()).getByText("devbox's maxd is too old for this. Update it first.")
		).toBeInTheDocument();
	});

	const missing = async (name: string) =>
		within(await card()).getByRole("combobox", {
			name: new RegExp(`^When an agent needs access it doesn't have on ${name},`),
		});

	it("asks you by default when an agent needs access it doesn't have", async () => {
		await renderDevice("link-mac");
		expect(await missing("Mac")).toHaveTextContent("Ask me");
		expect(await missing("devbox")).toHaveTextContent("Ask me");
		expect(
			within(await card()).getByText(
				"A test device, starting an agent, or reaching an agent its access doesn't cover. Ask me is the default."
			)
		).toBeInTheDocument();
	});

	it("saves Refuse, keeping the other settings", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		await choose(await missing("Mac"), "Refuse");

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				missing_access: "refuse",
				read_other_agents: true,
				default_permission: "auto",
			})
		);
		expect(await within(await card()).findByText("Saved")).toBeInTheDocument();
		expect(await missing("Mac")).toHaveTextContent("Refuse");
	});

	it("shows Refuse and can't change on a maxd from before the cards", async () => {
		await renderDevice("link-devbox", "connected", devboxAs("linux", ACCESS_ASK_SINCE - 1));
		const picker = await missing("devbox");
		expect(picker).toHaveTextContent("Refuse");
		expect(picker).toBeDisabled();
		expect(
			within(await card()).getByText("devbox's maxd is too old for this. Update it first.")
		).toBeInTheDocument();
		expect(await missing("Mac")).toBeEnabled();
	});
});

describe("placement", () => {
	it("saves Prefer and keeps the rest", async () => {
		const { source } = await renderDevice("link-devbox");
		const save = vi.spyOn(source, "setDeviceSettings");
		const region = await deviceCard("Agents", "Placement for devbox");
		const placement = within(region).getByRole("combobox", { name: "Placement, Normal" });
		fireEvent.click(placement);
		const prefer = (await screen.findAllByRole("option")).find((o) =>
			o.textContent?.startsWith("Prefer")
		);
		if (!prefer) throw new Error("No Prefer option");
		fireEvent.pointerDown(prefer, { pointerType: "mouse" });
		fireEvent.click(prefer);

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-devbox",
				placement: "prefer",
				workspace_network: "agentbr0",
			})
		);
		expect(await within(region).findByText("Saved")).toBeInTheDocument();
		expect(
			within(region).getByRole("combobox", { name: "Placement, Prefer" })
		).toBeInTheDocument();
	});
});

describe("what an agent left running", () => {
	it("counts unmarked commands as left running by default and saves Waiting", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const region = await settling("Mac");
		const group = within(region).getByRole("group", {
			name: "Background commands it didn't mark",
		});
		const left = within(group).getByRole("button", { name: "Left running" });
		const waiting = within(group).getByRole("button", { name: "Waiting" });
		expect(left).toHaveAttribute("aria-pressed", "true");
		expect(waiting).toHaveAttribute("aria-pressed", "false");
		expect(
			within(region).getByText(
				"Counted as left running: the agent is Done · serving when its turn ends."
			)
		).toBeInTheDocument();

		fireEvent.click(waiting);
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({ device: "dev-mac", unmarked_work: "waiting" })
		);
		expect(await within(region).findByText("Saved")).toBeInTheDocument();
		expect(within(group).getByRole("button", { name: "Waiting" })).toHaveAttribute(
			"aria-pressed",
			"true"
		);
		expect(
			within(region).getByText(
				"Counted as waiting: no Done until they end. A dev server it forgot to mark keeps it Waiting."
			)
		).toBeInTheDocument();
	});

	it("can't change on a maxd from before the setting", async () => {
		const before = devboxAs("linux", STATUSES_SINCE - 1);
		await renderDevice("link-devbox", "connected", before);
		const region = await settling("devbox");
		for (const name of ["Left running", "Waiting"])
			expect(within(region).getByRole("button", { name })).toBeDisabled();
		expect(
			within(region).getByText("devbox's maxd is too old for this. Update it first.")
		).toBeInTheDocument();
	});
});

describe("banked resets", () => {
	const resets = (name: string) => deviceCard("Agents", `Banked resets on ${name}`);

	it("is 1 day before by default and saves Off, keeping the rest", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		const region = await resets("Mac");
		const picker = within(region).getByRole("combobox", {
			name: "Notice before one expires, 1 day before",
		});
		fireEvent.click(picker);
		const options = await screen.findAllByRole("option");
		expect(options.map((o) => o.textContent)).toEqual([
			"Off",
			"1 hour before",
			"1 day before",
			"3 days before",
		]);
		fireEvent.pointerDown(options[0]!, { pointerType: "mouse" });
		fireEvent.click(options[0]!);

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				device: "dev-mac",
				reset_notice_hours: 0,
				default_permission: "auto",
				chat_gap_minutes: 30,
			})
		);
		expect(await within(region).findByText("Saved")).toBeInTheDocument();
	});

	it("can't change on a maxd from before the setting", async () => {
		const before = (source: DataSource): DataSource => ({
			...source,
			snapshot: async () => {
				const snapshot = await source.snapshot();
				const entities = snapshot.entities.map((e): Entity => {
					if (e.entity !== "device_settings" || e.device !== "dev-devbox") return e;
					const rest = { ...e };
					delete rest.reset_notice_hours;
					return rest;
				});
				return { ...snapshot, entities };
			},
		});
		await renderDevice("link-devbox", "connected", before);
		const region = await resets("devbox");
		expect(within(region).getByRole("combobox")).toBeDisabled();
		expect(
			within(region).getByText("devbox's maxd is too old for this. Update it first.")
		).toBeInTheDocument();
	});
});

describe("skill library", () => {
	const library = (name: string) => deviceCard("Overview", `Skill library for ${name}`);

	it("shows which device holds it, and the holder can't turn it off", async () => {
		await renderDevice("link-mac");
		const region = await library("Mac");
		const toggle = within(region).getByRole("switch", { name: "Holds the skill library" });
		expect(toggle).toBeChecked();
		expect(toggle).toHaveAttribute("aria-disabled", "true");
		expect(
			within(region).getByText(
				"Mac holds the skill library. To move it, turn this on for another device."
			)
		).toBeInTheDocument();
	});

	it("moves it to another device", async () => {
		const { source } = await renderDevice("link-devbox");
		const move = vi.spyOn(source, "moveSkillLibrary");
		const save = vi.spyOn(source, "setDeviceSettings");
		const region = await library("devbox");
		expect(
			within(region).getByText(
				"Mac holds it now. Turning this on moves it and its sources to devbox."
			)
		).toBeInTheDocument();
		const toggle = within(region).getByRole("switch", { name: "Holds the skill library" });
		expect(toggle).not.toBeChecked();
		fireEvent.click(toggle);

		expect(move).toHaveBeenCalledWith("dev-devbox");
		expect(save).not.toHaveBeenCalled();
		expect(await within(region).findByText("Moved")).toBeInTheDocument();
		expect(
			within(region).getByRole("switch", { name: "Holds the skill library" })
		).toBeChecked();
	});

	it("says why it didn't move", async () => {
		const { source } = await renderDevice("link-devbox");
		const reason =
			"Mac has approved skill changes it hasn't pushed. Push the library's approvals first.";
		vi.spyOn(source, "moveSkillLibrary").mockResolvedValue({
			status: "ok",
			data: { status: "refused", reason },
		});
		const region = await library("devbox");
		fireEvent.click(within(region).getByRole("switch", { name: "Holds the skill library" }));
		expect(await within(region).findByText(reason)).toBeInTheDocument();
		expect(
			within(region).getByRole("switch", { name: "Holds the skill library" })
		).not.toBeChecked();
	});
});

describe("device links", () => {
	it("turns a link off and allows it again", async () => {
		renderDevicePage("link-devbox");
		const region = await screen.findByRole("region", { name: "Device links for devbox" });
		expect(await within(region).findByText("Linked")).toBeInTheDocument();

		fireEvent.click(within(region).getByRole("button", { name: "Remove MacBook Pro" }));
		fireEvent.click(within(region).getByRole("button", { name: "Remove link" }));
		expect(await within(region).findByText("Off")).toBeInTheDocument();

		fireEvent.click(await within(region).findByRole("button", { name: "Allow MacBook Pro" }));
		expect(await within(region).findByText("Linked")).toBeInTheDocument();
		expect(within(region).getByRole("button", { name: "Remove MacBook Pro" })).toBeEnabled();
	});
});

describe("network access", () => {
	const region = (name: string) => deviceCard("Network", `Network access for ${name}`);

	// The mock source with devbox's network access changed by `access`, and
	// `more` besides.
	const devboxAccess =
		(access: Partial<NetworkAccess> | null, more: Entity[] = []) =>
		(source: DataSource): DataSource => ({
			...source,
			snapshot: async () => {
				const snapshot = await source.snapshot();
				const entities = snapshot.entities.flatMap((e): Entity[] =>
					e.entity === "network_access" && e.device === DEVBOX
						? access
							? [{ ...e, ...access }]
							: []
						: [e]
				);
				return { ...snapshot, entities: [...entities, ...more] };
			},
		});

	it("is off until you turn it on, then lists the addresses phones use", async () => {
		const { source } = await renderDevice("link-devbox");
		const save = vi.spyOn(source, "setDeviceSettings");
		const section = await region("devbox");
		expect(
			within(section).getByText(
				"Phones on the same network or tailnet can reach devbox while it's on."
			)
		).toBeInTheDocument();
		expect(within(section).getByRole("textbox", { name: "Port" })).toHaveValue("7466");
		expect(within(section).queryByText("Addresses for phones")).toBeNull();

		const toggle = within(section).getByRole("switch", { name: "Network access" });
		expect(toggle).not.toBeChecked();
		fireEvent.click(toggle);

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({ device: DEVBOX, network: { on: true } })
		);
		expect(await within(section).findByText("Addresses for phones")).toBeInTheDocument();
		expect(within(section).getByText("192.168.1.30")).toBeInTheDocument();
		expect(within(section).getByRole("switch", { name: "Network access" })).toBeChecked();
	});

	it("lets the addresses be selected, but not their label", async () => {
		await renderDevice(
			"link-devbox",
			"connected",
			devboxAccess({ on: true, hosts: ["192.168.1.30", "devbox.example.net"] })
		);
		const section = await region("devbox");
		expect(await within(section).findByText("192.168.1.30, devbox.example.net")).toHaveClass(
			"selectable"
		);
		expect(within(section).getByText("Addresses for phones").closest(".selectable")).toBeNull();
	});

	it("saves a new port and says why it won't take one that isn't", async () => {
		const { source } = await renderDevice("link-devbox");
		const save = vi.spyOn(source, "setDeviceSettings");
		const section = await region("devbox");
		const port = within(section).getByRole("textbox", { name: "Port" });
		fireEvent.change(port, { target: { value: "70000" } });
		fireEvent.blur(port);
		expect(save).not.toHaveBeenCalled();
		expect(
			within(section).getByText("70000 isn't a port. Ports run from 1 to 65535.")
		).toBeInTheDocument();
		// What you typed stays, to correct. Esc puts back the port it has.
		expect(port).toHaveValue("70000");
		expect(port).toBeInvalid();
		fireEvent.keyDown(port, { key: "Escape" });
		expect(port).toHaveValue("7466");
		expect(within(section).queryByText(/isn't a port/)).toBeNull();
		expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();

		fireEvent.change(port, { target: { value: "7500" } });
		fireEvent.keyDown(port, { key: "Enter" });
		expect(save).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ device: DEVBOX, network: { port: 7500 } })
		);
	});

	it("shows what keeps it from listening", async () => {
		const problem = "Port 7466 is in use on this device. Pick another port.";
		await renderDevice("link-devbox", "connected", devboxAccess({ on: true, problem }));
		const section = await region("devbox");
		expect(within(section).getByText(problem)).toBeInTheDocument();
		expect(within(section).queryByText("Addresses for phones")).toBeNull();
	});

	it("lists the phones signed in, and Revoke ends a sign-in", async () => {
		const phone: Entity = {
			entity: "phone",
			id: "phone-1",
			name: "Work phone",
			ssh_public: "ssh-ed25519 AAAA",
			push_public: "AAAA",
			paired_at: NOW,
			device: DEVBOX,
			push: [],
		};
		const session: Entity = {
			entity: "phone_session",
			id: "session-1",
			device: DEVBOX,
			phone: "phone-1",
			created: NOW - 60 * 60 * 1000,
			expires: NOW + 29 * 24 * 60 * 60 * 1000,
			last_used: null,
		};
		const { source } = await renderDevice(
			"link-devbox",
			"connected",
			devboxAccess({ on: true, hosts: ["192.168.1.30"] }, [phone, session])
		);
		const revoke = vi
			.spyOn(source, "revokePhoneSession")
			.mockResolvedValue({ status: "ok", data: { status: "done" } });
		const section = await region("devbox");
		expect(within(section).getByText("Work phone")).toBeInTheDocument();
		expect(within(section).getByText(/, never used, expires in 29 d$/)).toBeInTheDocument();

		fireEvent.click(within(section).getByRole("button", { name: "Revoke" }));
		fireEvent.click(within(section).getByRole("button", { name: "Revoke" }));
		expect(revoke).toHaveBeenCalledWith("session-1");
	});

	it("has no section on a device from before network access", async () => {
		await renderDevice("link-devbox", "connected", devboxAccess(null));
		// The tab stays for its GitLab cards.
		await openDeviceTab("devbox", "Network");
		expect(
			screen.queryByRole("region", { name: "Network access for devbox" })
		).not.toBeInTheDocument();
	});

	// The mock source with the Mac's network access on, listing the LAN
	// only, and a phone's book that still keeps its tailnet address.
	const macOnLan = (source: DataSource): DataSource => ({
		...source,
		snapshot: async () => {
			const snapshot = await source.snapshot();
			const entities = snapshot.entities.map((e): Entity =>
				e.entity === "network_access" && e.device === MAC
					? { ...e, on: true, hosts: ["192.168.1.20"], pin: "pin" }
					: e
			);
			const book: Entity = {
				entity: "phone_book",
				phone: "phone-sample",
				device: DEVBOX,
				devices: [
					{
						device: MAC,
						name: "Mac",
						routes: [],
						host_key: "",
						network: { hosts: ["192.168.1.20", "100.101.1.5"], port: 7466, pin: "pin" },
					},
				],
			};
			return { ...snapshot, entities: [...entities, book] };
		},
	});

	it("warns on this Mac while Tailscale is off, with the address connecting adds", async () => {
		await renderDevice("link-mac", "tailscale_off", macOnLan);
		const section = await region("Mac");
		expect(within(section).getByText("Tailscale is off on this Mac")).toBeInTheDocument();
		expect(
			within(section).getByText(
				"Phones can't reach Mac over the tailnet until Tailscale is connected. Connecting adds 100.101.1.5."
			)
		).toBeInTheDocument();
	});

	it("says nothing about Tailscale while it's connected", async () => {
		await renderDevice("link-mac", "connected", macOnLan);
		const section = await region("Mac");
		expect(within(section).getByText("192.168.1.20")).toBeInTheDocument();
		expect(within(section).queryByText(/Tailscale/)).toBeNull();
	});

	it("saves how long and how many old addresses phones keep, typed too, and resets them", async () => {
		const { source } = await renderDevice("link-devbox");
		const save = vi.spyOn(source, "setDeviceSettings");
		const part = await deviceCard("Network", "Remembered addresses for devbox");
		expect(within(part).getByText("30 days, up to 8, by default")).toBeInTheDocument();
		const keepFor = () =>
			within(part).getByRole("combobox", { name: /^Keep old addresses for,/ });
		const keepAtMost = () => within(part).getByRole("combobox", { name: /^Keep at most,/ });
		expect(within(part).getByRole("button", { name: "Reset to default" })).toBeDisabled();

		await choose(keepFor(), "90 days");
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ remembered_addresses: { days: 90, count: 8 } })
			)
		);
		await choose(keepFor(), "Custom…");
		const typed = within(part).getByRole("textbox", { name: "Keep old addresses for" });
		fireEvent.change(typed, { target: { value: "45" } });
		fireEvent.keyDown(typed, { key: "Enter" });
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ remembered_addresses: { days: 45, count: 8 } })
			)
		);
		await choose(keepAtMost(), "4 addresses");
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ remembered_addresses: { days: 45, count: 4 } })
			)
		);

		// Off keeps only the addresses listed now, so the count has nothing to do.
		await choose(keepFor(), "Off");
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ remembered_addresses: { days: 0, count: 4 } })
			)
		);
		await waitFor(() => expect(keepAtMost()).toBeDisabled());

		fireEvent.click(within(part).getByRole("button", { name: "Reset to default" }));
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ remembered_addresses: { days: 30, count: 8 } })
			)
		);
	});

	it("asks to update a maxd from before remembered addresses", async () => {
		const old = (source: DataSource): DataSource => ({
			...source,
			snapshot: async () => {
				const snapshot = await source.snapshot();
				const entities = snapshot.entities.map((e): Entity => {
					if (e.entity !== "device_settings" || e.device !== DEVBOX) return e;
					const rest = { ...e };
					delete rest.remembered_addresses;
					return rest;
				});
				return { ...snapshot, entities };
			},
		});
		await renderDevice("link-devbox", "connected", old);
		const part = await deviceCard("Network", "Remembered addresses for devbox");
		expect(
			within(part).getAllByText("devbox's maxd is too old for these. Update it first.")
		).toHaveLength(2);
		expect(
			within(part).getByRole("combobox", { name: /^Keep old addresses for,/ })
		).toBeDisabled();
	});
});

describe("app keys", () => {
	const keys = async (name: string) =>
		within(await settingsCard("App keys")).getByRole("region", {
			name: `App keys for ${name}`,
		});

	it("warns about a key this Mac didn't add, and removes it", async () => {
		const { source } = await renderDevice("link-devbox");
		const remove = vi.spyOn(source, "removeAppKey");
		const region = await keys("devbox");
		expect(
			await within(region).findByText(
				/^devbox has trusted an app key this Mac didn't add since /
			)
		).toBeInTheDocument();
		expect(within(region).getByText(/^This Mac, Sent at setup, added /)).toBeInTheDocument();
		// Only the other Mac's key has a Remove.
		expect(within(region).getAllByRole("button", { name: "Remove" })).toHaveLength(1);
		expect(within(region).queryByRole("button", { name: "Make a new app key" })).toBeNull();

		fireEvent.click(within(region).getByRole("button", { name: "Remove" }));
		fireEvent.click(within(region).getByRole("button", { name: "Remove" }));
		expect(remove).toHaveBeenCalledWith(DEVBOX, expect.stringMatching(/^b3RoZXI/));
		await expect.poll(() => within(region).queryByText("MaxHQ on travel-mac")).toBeNull();
		expect(within(region).getByText("MaxHQ on studio-mac")).toBeInTheDocument();
		expect(within(region).queryByText(/didn't add since/)).toBeNull();
	});

	it("makes a new key from this Mac's page", async () => {
		const { source } = await renderDevice("link-mac");
		const rotate = vi.spyOn(source, "rotateAppKey");
		const region = await keys("Mac");
		expect(
			await within(region).findByText(/^Makes a new key for this Mac and moves every device/)
		).toBeInTheDocument();
		expect(within(region).queryByRole("button", { name: "Remove" })).toBeNull();
		fireEvent.click(within(region).getByRole("button", { name: "Make a new app key" }));
		fireEvent.click(within(region).getByRole("button", { name: "Make it" }));
		expect(rotate).toHaveBeenCalled();
		expect(
			await within(region).findByText(/^This Mac, Added by a trusted app, /)
		).toBeInTheDocument();
	});
});

describe("Claude setup-tokens", () => {
	const tokens = (name: string) => deviceCard("Agents", `Claude setup-tokens for ${name}`);
	const toggle = async (name: string) =>
		within(await tokens(name)).getByRole("switch", { name: "Take setup-tokens" });

	// The mock source with devbox's maxd from before the setting.
	const before = (source: DataSource): DataSource => ({
		...source,
		snapshot: async () => {
			const snapshot = await source.snapshot();
			const entities = snapshot.entities.map((e): Entity => {
				if (e.entity !== "device_settings" || e.device !== "dev-devbox") return e;
				const rest = { ...e };
				delete rest.claude_setup_token;
				return rest;
			});
			return { ...snapshot, entities };
		},
	});

	it("is off by default, and says what turning it on means before it does", async () => {
		const { source } = await renderDevice("link-mac");
		const save = vi.spyOn(source, "setDeviceSettings");
		expect(
			within(await tokens("Mac")).getByText("Off by default. For personal use")
		).toBeInTheDocument();
		expect(await toggle("Mac")).not.toBeChecked();

		fireEvent.click(await toggle("Mac"));
		let dialog = await screen.findByRole("alertdialog");
		expect(dialog).toHaveTextContent("Turn on setup-tokens for Mac?");
		expect(dialog).toHaveTextContent("This is for personal use.");
		expect(dialog).toHaveTextContent("stores your Claude setup-token on Mac");
		expect(dialog).toHaveTextContent("sign in with claude on each device");
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(save).not.toHaveBeenCalled();
		expect(await toggle("Mac")).not.toBeChecked();

		fireEvent.click(await toggle("Mac"));
		dialog = await screen.findByRole("alertdialog");
		fireEvent.click(within(dialog).getByRole("button", { name: "Turn on" }));
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({ device: "dev-mac", claude_setup_token: true })
			)
		);
		expect(await within(await tokens("Mac")).findByText("Saved")).toBeInTheDocument();
		expect(await toggle("Mac")).toBeChecked();
	});

	it("turns off without asking", async () => {
		const { source } = await renderDevice("link-devbox");
		const save = vi.spyOn(source, "setDeviceSettings");
		expect(await toggle("devbox")).toBeChecked();
		fireEvent.click(await toggle("devbox"));
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({ device: "dev-devbox", claude_setup_token: false })
			)
		);
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});

	it("reads on for a maxd from before the setting, which can't change it", async () => {
		await renderDevice("link-devbox", "connected", before);
		const on = await toggle("devbox");
		expect(on).toBeChecked();
		expect(on).toHaveAttribute("data-disabled");
		expect(
			within(await tokens("devbox")).getByText(
				"devbox's maxd is too old for this, and takes setup-tokens. Update it first."
			)
		).toBeInTheDocument();
	});
});
