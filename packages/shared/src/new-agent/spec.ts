// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the new-agent form offers and what it sends. The form keeps what you
// picked, and `resolve` turns that into a consistent set against the view:
// a device from the project's checkout or the folder's device, a login on
// that device, a model that login has and a mode its CLI can run. Anything
// you haven't picked, or that no longer fits, falls back to a default, and
// the defaults lean toward a place where an agent can start now. When more
// than one device could take the agent and you haven't picked, the one with
// the most free CPU and memory for its placement wins. An agent in a folder
// can get a git worktree of its own, and a worktree made for another agent
// is never the default place.

import { t } from "../i18n";

import type {
	Account,
	AccountId,
	AcpFeatures,
	AgentPlace,
	AgentSpec,
	DeviceId,
	NewWorktree,
	PermissionMode,
	ProjectId,
	Vendor,
	Workspace,
	WorkspaceId,
} from "../bindings";
import { whyNot } from "../data/failure";
import type { ActionResult, DeviceLoad } from "../data/source";
import { NOT_OFFERED } from "../agent-view/controls";
import { chooseDevice, PLACEMENT_WEIGHT } from "../fleet/balance";
import { baseProblem, branchProblem, folderClash } from "./branch";
import { agentOfAccount } from "../settings/acp-agents";
import { listFor } from "../settings/priority-list";
import {
	MODE_HINT,
	MODE_LABEL,
	MODES,
	modeShown,
	startingMode,
	vendorHasMode,
} from "../settings/permission";
import {
	cloudAccountOptions,
	entryOf,
	localAccountOption,
	localModelOptions,
	resolveLocal,
	shownLocalModel,
} from "../local-models/select";
import { accountKind, isLocalAccount, type KindMark } from "../status/agent-kind";
import { hasWords, searchWords } from "../lib/words";
import { formatClock, plural } from "../status/format";
import type { Tone } from "../tasks/format";
import { accountName, accountWindows, blockingWindow, type WindowView } from "../status/usage";
import { all, type ViewState } from "../view/replica";
import { deviceName, isConnected, modelsOf, workspaceName } from "../view/select";
import { listedProjects } from "../view/own-projects";
import { cloneOf } from "../workspaces/state";
import { isSideFolder, mainFoldersFirst, makesWorktrees } from "../workspaces/worktrees";

import { isAbsolutePath } from "../folders/path";
/** What you picked in the form. Unset fields take their default. */
export type Choices = {
	/** A project's checkout, or any folder on a device. */
	readonly place: "project" | "folder";
	readonly project: ProjectId | null;
	readonly workspace: WorkspaceId | null;
	/** The device a folder is on. */
	readonly device: DeviceId | null;
	/** The folder's absolute path on its device. */
	readonly path: string;
	readonly account: AccountId | null;
	/** Unset runs the login's default model. */
	readonly model: string | null;
	/** Unset runs at the device's default level, and so does an empty one, which you picked. */
	readonly effort: string | null;
	/** Unset starts in the device's default mode. */
	readonly mode: PermissionMode | null;
	readonly title: string;
	readonly first: string;
	/** The branch for an agent in a container or a worktree. Empty lets `maxd` name one. */
	readonly branch: string;
	/** Starts an agent in a folder in a git worktree of its own. Unset doesn't. */
	readonly worktree: boolean | null;
	/** What the worktree's new branch starts from. Empty lets `maxd` pick. */
	readonly base: string;
};

/** One entry in a picker. */
export type Option = {
	readonly value: string;
	readonly label: string;
	/** A second line under the label. */
	readonly detail?: string;
	/** Draws the second line as a warning. */
	readonly warn?: boolean;
	/** A short tag on the right, such as "Not in Codex". */
	readonly tag?: string;
	/** The tag's color, such as green for a local model that fits. Plain when not set. */
	readonly tone?: Tone;
	readonly disabled?: boolean;
	/** The heading of the group the entry sits under. */
	readonly group?: string;
	/** A login's own usage windows, drawn as bars on the right. */
	readonly usage?: readonly WindowView[];
	/** The mark an Agent entry shows, such as Codex's or a cloud service's. */
	readonly mark?: KindMark;
};

/** The entries whose name or second line has every word of `query`. */
export const filterOptions = (options: readonly Option[], query: string): Option[] => {
	const words = searchWords(query);
	return options.filter((o) => hasWords(`${o.label}\n${o.detail ?? ""}`, words));
};

/** The form's choices made consistent with the view. */
export type Resolved = {
	readonly place: "project" | "folder";
	readonly project: ProjectId | null;
	readonly workspace: Workspace | undefined;
	readonly device: DeviceId | null;
	readonly path: string;
	readonly account: Account | undefined;
	/** The model to send, or null for the login's default. */
	readonly model: string | null;
	/** The model the picker shows, or null when the login hasn't listed any. */
	readonly shownModel: string | null;
	readonly mode: PermissionMode;
	readonly title: string | null;
	readonly first: string | null;
	/** A container's branch to send, or null for a new one `maxd` names. */
	readonly branch: string | null;
	/** The worktree to ask for, or null to run in the place itself. */
	readonly worktree: Pick<NewWorktree, "branch" | "base"> | null;
	/** Whether the device is the balancer's pick, not yours or the project's. */
	readonly balanced: boolean;
};

/** The form you get with nothing picked, for a project or for the folder of nothing. */
export const emptyChoices = (project: ProjectId | null = null): Choices => ({
	place: "project",
	project,
	workspace: null,
	device: null,
	path: "",
	account: null,
	model: null,
	effort: null,
	mode: null,
	title: "",
	first: "",
	branch: "",
	worktree: null,
	base: "",
});

/** The choices the form opens with: in `project`, or in a folder when there's no project at all. */
export const openingChoices = (view: ViewState, project: ProjectId | null): Choices => {
	const empty = emptyChoices(project);
	return projectOptions(view).length > 0 ? empty : { ...empty, place: "folder" };
};

// Whether an agent could start on the device right now.
const ready = (view: ViewState, device: DeviceId): boolean =>
	isConnected(view, device) && all(view, "account").some((a) => a.device === device);

// A project's places, with its worktrees and inner folders last, so none
// of them is the default while there's a main folder.
const workspacesOf = (view: ViewState, project: ProjectId): Workspace[] =>
	mainFoldersFirst(
		view,
		all(view, "workspace")
			.filter((w) => w.project === project)
			.sort((a, b) => a.id.localeCompare(b.id))
	);

const agentsOn = (view: ViewState, device: DeviceId): number =>
	all(view, "agent").filter(
		(a) => a.parent === null && view.tables.workspace.get(a.workspace)?.device === device
	).length;

/** Whether a workspace is a container, where each agent gets its own branch. */
export const inContainer = (workspace: Workspace | undefined): boolean =>
	workspace?.location.type === "container";

/** Where a workspace lives, in a few words. */
export const workspaceWhere = (workspace: Workspace): string =>
	workspace.location.type === "container"
		? t("{{value1}} container", { value1: workspace.location.instance })
		: workspace.location.path;

/** Your projects that have a checkout somewhere, by name, with the one `picked`, if any. */
export const projectOptions = (view: ViewState, picked: ProjectId | null = null): Option[] =>
	listedProjects(view, picked)
		.map((project) => ({ project, places: workspacesOf(view, project.id) }))
		.filter(({ places }) => places.length > 0)
		.map(({ project, places }) => ({
			value: project.id,
			label: project.name,
			detail: [...new Set(places.map((w) => deviceName(view, w.device)))].join(", "),
		}));

/** The Runs on entry that stands for a project's worktrees, which no workspace ID can match. */
export const IN_WORKTREE = "*worktree";

const placeOption = (view: ViewState, workspace: Workspace, label: string): Option => {
	const up = isConnected(view, workspace.device);
	return {
		value: workspace.id,
		label,
		detail: up ? workspaceWhere(workspace) : t("Not connected"),
		disabled: !up,
	};
};

/**
 * Where a project's agent can run: its main folder on each device and its
 * containers, then one entry for the worktrees and inner folders agents ran
 * in, which {@link worktreeOptions} lists.
 */
export const workspaceOptions = (view: ViewState, project: ProjectId): Option[] => {
	const places = workspacesOf(view, project);
	const sides = places.filter((w) => isSideFolder(view, w));
	return [
		...places
			.filter((w) => !sides.includes(w))
			.map((w) => placeOption(view, w, deviceName(view, w.device))),
		...(sides.length > 0
			? [
					{
						value: IN_WORKTREE,
						label: t("An existing worktree…"),
						detail: t("{{count}} to pick from", { count: sides.length }),
						disabled: !sides.some((w) => isConnected(view, w.device)),
					},
				]
			: []),
	];
};

/** A project's worktrees and inner folders, the one an agent last ran in first. */
export const worktreeOptions = (view: ViewState, project: ProjectId): Option[] => {
	const last = new Map<WorkspaceId, number>();
	for (const agent of all(view, "agent")) {
		const before = last.get(agent.workspace) ?? 0;
		last.set(agent.workspace, Math.max(before, agent.last_activity_at));
	}
	return workspacesOf(view, project)
		.filter((w) => isSideFolder(view, w))
		.sort((a, b) => (last.get(b.id) ?? 0) - (last.get(a.id) ?? 0) || a.id.localeCompare(b.id))
		.map((w) => ({
			...placeOption(view, w, workspaceName(w)),
			group: deviceName(view, w.device),
		}))
		.sort((a, b) => a.group.localeCompare(b.group));
};

/** What the Runs on picker shows for the place the form resolved to. */
export const runsOnValue = (view: ViewState, workspace: Workspace | undefined): string =>
	workspace === undefined ? "" : isSideFolder(view, workspace) ? IN_WORKTREE : workspace.id;

/** The workspace a Runs on entry picks: its own, or the latest worktree for {@link IN_WORKTREE}. */
export const runsOnPick = (
	view: ViewState,
	project: ProjectId | null,
	value: string
): WorkspaceId | null => {
	if (value !== IN_WORKTREE) return value;
	return (project && firstUsable(worktreeOptions(view, project))) || null;
};

/** Every device the client knows, with the ones that aren't connected turned off. */
export const deviceOptions = (view: ViewState): Option[] =>
	all(view, "device")
		.map((device) => ({ device, up: isConnected(view, device.id) }))
		.sort((a, b) => Number(b.up) - Number(a.up) || a.device.id.localeCompare(b.device.id))
		.map(({ device, up }) => {
			const name = deviceName(view, device.id);
			const own = device.name !== name ? `${device.name}, ` : "";
			return {
				value: device.id,
				label: name,
				detail: up
					? `${own}${plural(agentsOn(view, device.id), "agent")}`
					: t("Not connected"),
				disabled: !up,
			};
		});

const CLI_NAME: Record<Vendor, string> = {
	claude: "Claude Code",
	get codex() {
		return t("Codex CLI");
	},
	get cursor() {
		return t("Cursor CLI");
	},
	get acp() {
		return t("ACP agent");
	},
};

// The order logins come in, and which vendor's a form starts with when
// nothing says otherwise. ACP agents, which you add yourself, come last.
const VENDOR_PLACE: Record<Vendor, number> = { claude: 0, codex: 1, cursor: 2, acp: 3 };

const byVendor = (a: Account, b: Account): number =>
	VENDOR_PLACE[a.vendor] - VENDOR_PLACE[b.vendor] || a.id.localeCompare(b.id);

// What an account's detail names after the CLI: the email or label, or the
// program a local ACP agent runs.
const whoOf = (view: ViewState, account: Account): string =>
	account.vendor === "acp"
		? (agentOfAccount(view, account)?.program ?? account.label)
		: (account.email ?? account.label);

/**
 * The logins on a device, which pick the vendor too. The device's local
 * models come next as one Local entry, standing for `selected` when that's
 * one of its local accounts, and each cloud service it reaches last, as an
 * entry of its own.
 */
export const accountOptions = (
	view: ViewState,
	device: DeviceId,
	now: number,
	selected: AccountId | null = null
): Option[] => {
	const local = localAccountOption(view, device, selected);
	return all(view, "account")
		.filter((a) => a.device === device && !isLocalAccount(a))
		.sort(byVendor)
		.map((account): Option => {
			const blocked = blockingWindow(account);
			const until =
				blocked?.resetsAt != null && blocked.resetsAt > now
					? t(" until {{value1}}", { value1: formatClock(blocked.resetsAt) })
					: "";
			return {
				value: account.id,
				label: accountName(account),
				detail: blocked
					? t("{{CLI_NAME_account_vendor}}, at its limit{{until}}", {
							CLI_NAME_account_vendor: CLI_NAME[account.vendor],
							until: until,
						})
					: `${CLI_NAME[account.vendor]}, ${whoOf(view, account)}`,
				warn: blocked !== undefined,
				usage: accountWindows(account),
				mark: accountKind(account),
			};
		})
		.concat(local ? [local] : [], cloudAccountOptions(view, device));
};

/**
 * The models a login offers, with its default marked. A local login offers
 * the models of every local login under its Agent entry on its device,
 * grouped by server, so picking one can move to another server's login;
 * `modelChoice` reads the value back. A cloud service's login offers its
 * own models alone.
 */
export const modelOptions = (view: ViewState, account: Account | undefined): Option[] => {
	if (account && isLocalAccount(account))
		return localModelOptions(view, account.device, entryOf(view, account));
	const models = modelsOf(view, account);
	if (models.length === 0) {
		return account?.vendor === "acp"
			? [
					{
						value: "",
						label: t("Agent default"),
						detail: t("The agent didn't list its models"),
					},
				]
			: [
					{
						value: "",
						label: t("CLI default"),
						detail: t("The CLI hasn't listed its models yet"),
					},
				];
	}
	return models.map((m) => ({
		value: m.id,
		label: m.label,
		detail: m.default ? t("The default") : undefined,
	}));
};

/**
 * The five modes, with Plan turned off for Codex. A local ACP agent gets
 * only the ones it can run, as `acp` says.
 */
export const modeOptions = (vendor: Vendor | undefined, acp?: AcpFeatures | null): Option[] =>
	MODES.filter((mode) => vendor === undefined || modeShown(vendor, mode, acp)).map((mode) => {
		const can = vendor === undefined || vendorHasMode(vendor, mode, acp);
		return {
			value: mode,
			label: MODE_LABEL[mode],
			detail: MODE_HINT[mode],
			warn: mode === "full_access",
			tag: mode === "plan" && (vendor === undefined || !can) ? NOT_OFFERED : undefined,
			disabled: !can,
		};
	});

const firstUsable = (options: readonly Option[]): string | undefined =>
	options.find((o) => !o.disabled)?.value ?? options[0]?.value;

// The device a folder goes on: the one you picked while it's connected,
// else this Mac, else any connected device.
const folderDevice = (view: ViewState, wanted: DeviceId | null): DeviceId | null => {
	if (wanted && view.tables.device.has(wanted)) return wanted;
	const local = all(view, "device_link").find(
		(l) => l.route.type === "local" && l.device && isConnected(view, l.device)
	);
	if (local?.device) return local.device;
	return firstUsable(deviceOptions(view)) ?? null;
};

// The login to use on a device: the one you picked, else the device's own
// for the same vendor, else the project's default, else the first for the
// project's default vendor, else the first.
// A local login is only ever picked by name, never as a vendor's or the
// device's first.
const pickAccount = (
	view: ViewState,
	device: DeviceId | null,
	wanted: AccountId | null,
	project: ProjectId | null
): Account | undefined => {
	if (device === null) return undefined;
	const here = all(view, "account")
		.filter((a) => a.device === device)
		.sort((a, b) => Number(isLocalAccount(a)) - Number(isLocalAccount(b)) || byVendor(a, b));
	const settings = project ? view.tables.project.get(project) : undefined;
	const picked = wanted ? view.tables.account.get(wanted) : undefined;
	return (
		here.find((a) => a.id === wanted) ??
		here.find(
			(a) =>
				picked !== undefined &&
				!isLocalAccount(picked) &&
				a.vendor === picked.vendor &&
				!isLocalAccount(a)
		) ??
		here.find((a) => a.id === settings?.default_account) ??
		here.find((a) => a.vendor === settings?.default_vendor && !isLocalAccount(a)) ??
		here[0]
	);
};

// The vendor the agent would run: the login you picked, else the project's.
const wantedVendor = (view: ViewState, choices: Choices): Vendor | null => {
	const picked = choices.account ? view.tables.account.get(choices.account) : undefined;
	if (picked) return picked.vendor;
	const project = choices.project ? view.tables.project.get(choices.project) : undefined;
	return choices.place === "project" ? (project?.default_vendor ?? null) : null;
};

/**
 * The devices the balancer weighs for these choices: connected ones with a
 * login for the vendor that hold the project's checkout, or any such device
 * for a folder. Empty once you've picked the place, the project names its
 * own default, or only one device fits, since then there's nothing to weigh.
 */
export const balanceCandidates = (view: ViewState, choices: Choices): DeviceId[] => {
	const vendor = wantedVendor(view, choices);
	const fits = (device: DeviceId) =>
		isConnected(view, device) &&
		all(view, "account").some(
			(a) => a.device === device && (vendor === null || a.vendor === vendor)
		);
	let devices: DeviceId[];
	if (choices.place === "folder") {
		if (choices.device) return [];
		devices = all(view, "device").map((d) => d.id);
	} else {
		const project = resolveProject(view, choices);
		if (!project || choices.workspace) return [];
		const defaultWs = view.tables.project.get(project)?.default_workspace;
		const own = defaultWs ? view.tables.workspace.get(defaultWs) : undefined;
		if (own && ready(view, own.device)) return [];
		devices = workspacesOf(view, project).map((w) => w.device);
	}
	const fitting = [...new Set(devices)].filter(fits).sort();
	return fitting.length > 1 ? fitting : [];
};

/** The candidate with the most free CPU and memory for its placement, from fresh samples. */
export const pickBalanced = (
	view: ViewState,
	candidates: readonly DeviceId[],
	loads: readonly DeviceLoad[],
	now: number
): DeviceId | null =>
	chooseDevice(
		candidates.map((device) => {
			const sample = loads.find((l) => l.device === device);
			const placement = view.tables.device_settings.get(device)?.placement ?? "normal";
			return {
				device,
				load: sample?.load ?? null,
				receivedAt: sample?.received_at,
				weight: PLACEMENT_WEIGHT[placement],
			};
		}),
		now
	);

/** What the form says about a device the balancer picked. */
export const balanceNote = (view: ViewState, device: DeviceId): string =>
	t("{{deviceName_view__device}}: most free CPU and memory", {
		deviceName_view__device: deviceName(view, device),
	});

const resolveProject = (view: ViewState, choices: Choices): ProjectId | null => {
	const projects = choices.place === "folder" ? [] : projectOptions(view, choices.project);
	return (
		projects.find((o) => o.value === choices.project)?.value ??
		projects.find((o) => workspacesOf(view, o.value).some((w) => ready(view, w.device)))
			?.value ??
		projects[0]?.value ??
		null
	);
};

/**
 * The choices made consistent with the view, ready to show and to send.
 * `balanced` is the balancer's pick, used only where you haven't picked.
 */
export const resolve = (
	view: ViewState,
	choices: Choices,
	balanced: DeviceId | null = null
): Resolved => {
	const folder = choices.place === "folder";
	const project = resolveProject(view, choices);
	// Weighed only when the choices still leave it open.
	const weighed =
		balanced !== null && balanceCandidates(view, choices).includes(balanced) ? balanced : null;

	let workspace: Workspace | undefined;
	if (project) {
		const places = workspacesOf(view, project);
		const defaultWs = view.tables.project.get(project)?.default_workspace;
		workspace =
			places.find((w) => w.id === choices.workspace) ??
			places.find((w) => w.id === defaultWs && isConnected(view, w.device)) ??
			places.find((w) => w.device === weighed) ??
			places.find((w) => ready(view, w.device)) ??
			places.find((w) => isConnected(view, w.device)) ??
			places[0];
	}

	const device = folder
		? folderDevice(view, choices.device ?? weighed)
		: (workspace?.device ?? null);
	// With no login picked, a priority list's first step says what runs. A
	// step that's used up is its device's to pass over.
	const step =
		choices.account === null
			? listFor(view, project, device).find((one) => view.tables.account.has(one.account))
			: undefined;
	const wantedModel = choices.model ?? step?.model ?? null;
	const picked = pickAccount(view, device, step?.account ?? choices.account, project);
	// A local login always sends its model, since it has no CLI default.
	const local =
		picked && device !== null && isLocalAccount(picked)
			? resolveLocal(view, device, picked, wantedModel)
			: null;
	const account = local?.account ?? picked;
	const models = modelsOf(view, account);
	const model = local
		? local.model
		: models.some((m) => m.id === wantedModel)
			? wantedModel
			: null;
	const shownModel = local
		? shownLocalModel(local.account, local.model)
		: (model ?? models.find((m) => m.default)?.id ?? models[0]?.id ?? null);
	const branch = choices.branch.trim() || null;
	const inFolder = folder || (workspace !== undefined && !inContainer(workspace));
	const worktree =
		choices.worktree && inFolder && device !== null && makesWorktrees(view, device)
			? { branch, base: choices.base.trim() || null }
			: null;
	const vendor = account?.vendor;
	const mode =
		choices.mode && (!vendor || vendorHasMode(vendor, choices.mode, account?.acp))
			? choices.mode
			: device
				? startingMode(view, device, vendor ?? "claude", account?.acp)
				: "ask";

	return {
		place: choices.place,
		project,
		workspace,
		device,
		path: choices.path.trim(),
		account,
		model,
		shownModel,
		mode,
		title: choices.title.trim() || null,
		first: choices.first.trim() || null,
		branch: inContainer(workspace) ? branch : null,
		worktree,
		balanced: weighed !== null && device === weighed,
	};
};

/**
 * The choices after a pick. A branch applies only in a container and in a
 * worktree, and what it starts from only in a worktree, so each is dropped
 * once a pick leaves it nothing to apply to.
 */
export const pickChoices = (
	view: ViewState,
	choices: Choices,
	patch: Partial<Choices>,
	balanced: DeviceId | null = null
): Choices => {
	const next = { ...choices, ...patch };
	if (next.branch === "" && next.base === "") return next;
	const { workspace, worktree } = resolve(view, next, balanced);
	if (worktree) return next;
	return { ...next, branch: inContainer(workspace) ? next.branch : "", base: "" };
};

/** What starting would send, or why it can't start yet. */
export type Plan =
	| { readonly ok: true; readonly spec: AgentSpec }
	| { readonly ok: false; readonly reason: string };

/** The spec for the agent the form describes. */
export const planStart = (
	view: ViewState,
	choices: Choices,
	balanced: DeviceId | null = null
): Plan => {
	const r = resolve(view, choices, balanced);
	if (r.place === "project") {
		if (!r.project) return { ok: false, reason: t("Pick a project, or use a local folder") };
		if (!r.workspace) return { ok: false, reason: t("This project has no checkout yet") };
	}
	if (!r.device) return { ok: false, reason: t("Connect a device first") };
	const name = deviceName(view, r.device);
	if (!isConnected(view, r.device))
		return { ok: false, reason: t("{{name}} isn't connected", { name: name }) };
	const clone = r.workspace ? cloneOf(r.workspace) : null;
	if (clone)
		return {
			ok: false,
			reason:
				clone.state === "cloning"
					? t("An agent can start once the clone is done")
					: t("The clone has to finish first"),
		};
	if (r.place === "folder" && !isAbsolutePath(r.path)) {
		return { ok: false, reason: t("Type the folder's full path, starting with /") };
	}
	if (!r.account)
		return {
			ok: false,
			reason: t("{{name}} has no Claude, Codex or Cursor login", { name: name }),
		};
	const badBranch =
		r.branch === null
			? null
			: (branchProblem(r.branch) ??
				(r.workspace ? folderClash(view, r.workspace.id, r.branch) : null));
	const { worktree } = r;
	const badTree = worktree
		? ((worktree.branch === null ? null : branchProblem(worktree.branch)) ??
			(worktree.base === null ? null : baseProblem(worktree.base)))
		: null;
	const bad = badBranch ?? badTree;
	if (bad) return { ok: false, reason: bad };
	const place: AgentPlace = r.workspace
		? { type: "workspace", workspace: r.workspace.id }
		: { type: "folder", path: r.path };
	return {
		ok: true,
		spec: {
			vendor: r.account.vendor,
			account: r.account.id,
			place,
			model: r.model,
			permission: r.mode,
			title: r.title,
			first: r.first ? { text: r.first, attachments: [] } : null,
			branch: r.branch,
			...(worktree ? { worktree: { ...worktree, trusted: null } } : {}),
		},
	};
};

/** The words for a reply that didn't start an agent. */
export const startFailure = (result: ActionResult): string =>
	result.status === "ok" && result.data.status === "worktree_needs_trust"
		? t("This repository's own git settings name programs that need your yes first.")
		: whyNot(result) || t("It didn't start");
