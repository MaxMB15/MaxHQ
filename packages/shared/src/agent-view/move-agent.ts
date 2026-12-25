// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Moving an agent to another device. The Mac that runs the MaxHQ app moves
// it: a new agent starts on the other device, under any account signed in
// there, from a summary of the conversation, and the old one stops and
// settles. Its commits that aren't pushed and its changes go along into a
// worktree of their own there, when both devices can, and the old folder
// stays as it was. The tasks that Mac keeps for the agent follow it. The Move dialog picks the
// device, the account, the model and the folder there, with a checkout of
// the same repository picked first, and the banners on both agents point
// at each other. A maxd from before `MOVE_AGENT_SINCE` can't take part.
// When nothing of the agent's project is on that device, MaxHQ can make a
// container or a checkout for it there first: the dialog asks that device
// what it could make, shows exactly that, and Make it and move is your yes.
// The agent runs there in the lower of its mode now and that device's
// default, unless you pick the higher one.

import { t } from "../i18n";

import {
	type Account,
	type AccountId,
	type Agent,
	type AgentId,
	type DeviceId,
	MOVE_AGENT_SINCE,
	type MakeOffer,
	type MoveTo,
	type MoveWork,
	type NewPlace,
	type PermissionMode,
	type ProjectId,
	type Vendor,
	type Workspace,
	type WorkspaceId,
} from "../bindings";
import {
	makesLine,
	makesNote,
	makesPlaces,
	pickedPlace,
	placeFacts,
	type PlacePick,
	placeShort,
	whyLine,
} from "../agent-access/move-place";
import { workGoes, workLines } from "../agent-access/move-work";
import { followLine } from "../dispatch/plan";
import { dispatcherDevice } from "../dispatch/reach";
import {
	accountOptions,
	deviceOptions,
	modelOptions,
	type Option,
	workspaceWhere,
} from "../new-agent/spec";
import { isAbsolutePath } from "../folders/path";
import { resolveLocal, shownLocalModel } from "../local-models/select";
import { agentMode, MODE_LABEL, movedModes, runnable, startingMode } from "../settings/permission";
import {
	accountKind,
	accountKindName,
	agentKind,
	agentKindName,
	isLocalAccount,
	kindName,
} from "../status/agent-kind";
import { tasksTargeting } from "../tasks/place";
import { ownPlaces } from "../view/own-projects";
import { all, type ViewState } from "../view/replica";
import {
	deviceName,
	dispatcherHomes,
	linkForDevice,
	modelsOf,
	workspaceName,
} from "../view/select";
import { mainFolders, mainFoldersFirst } from "../workspaces/worktrees";

import { inTurn } from "./outside";

/** Whether the maxd on `device` takes part in a move. */
export const takesMove = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= MOVE_AGENT_SINCE;
};

/** The device an agent runs on, when the view has its folder. */
export const agentDevice = (view: ViewState, agent: Agent): DeviceId | null =>
	view.tables.workspace.get(agent.workspace)?.device ?? null;

/**
 * Whether an agent can move at all: a lead MaxHQ runs that hasn't moved
 * yet, and not one of a dispatcher's.
 */
export const canMove = (view: ViewState, agent: Agent): boolean =>
	agent.control === "held" &&
	agent.parent === null &&
	!agent.moved?.to &&
	!dispatcherHomes(view).has(agent.workspace);

/** Why an agent can't move now, or null when it can. */
export const moveBlocked = (view: ViewState, agent: Agent): string | null => {
	const home = dispatcherDevice(view);
	const from = agentDevice(view, agent);
	if (home === null || from === null) return t("Moving needs the Mac that runs MaxHQ.");
	for (const device of from === home ? [home] : [home, from]) {
		if (!takesMove(view, device)) {
			return t("Moving needs a newer maxd on {{device}}.", {
				device: deviceName(view, device),
			});
		}
	}
	if (all(view, "device").every((device) => device.id === from)) {
		return t("There's no other device to move it to.");
	}
	return null;
};

/** The devices an agent can move to, with the ones that can't take it now turned off. */
export const moveDeviceOptions = (view: ViewState, agent: Agent): Option[] => {
	const from = agentDevice(view, agent);
	return deviceOptions(view)
		.filter((option) => option.value !== from)
		.map((option) =>
			option.disabled || takesMove(view, option.value)
				? option
				: { ...option, detail: t("Needs a newer maxd"), disabled: true }
		);
};

/** A vendor MaxHQ signs in to on a device. */
export type SignInVendor = Exclude<Vendor, "acp">;

const SIGN_INS: readonly SignInVendor[] = ["claude", "codex", "cursor"];

/**
 * The vendors with no account on `device`, each one you can sign in to
 * there. A local model's account isn't a Claude sign-in.
 */
export const missingVendors = (view: ViewState, device: DeviceId): SignInVendor[] => {
	const there = new Set(
		all(view, "account")
			.filter((account) => account.device === device && !isLocalAccount(account))
			.map((account) => account.vendor)
	);
	return SIGN_INS.filter((vendor) => !there.has(vendor));
};

/**
 * What an agent or account goes by when moving, such as "Codex", "Local"
 * or a cloud service's name, so the same service on another device counts
 * as the same.
 */
const ownName = (view: ViewState, agent: Agent): string =>
	agentKindName(agent, view.tables.account, view.tables.model_server);

const accountKindNameIn = (view: ViewState, account: Account): string =>
	accountKindName(account, view.tables.model_server);

/**
 * The accounts on `device`, the agent's own kind first, then the vendors
 * not signed in there, turned off. The Local entry stands for `selected`
 * when that's one of the device's local accounts.
 */
export const moveAccountOptions = (
	view: ViewState,
	agent: Agent,
	device: DeviceId,
	now: number,
	selected: AccountId | null = null
): Option[] => {
	const options = accountOptions(view, device, now, selected);
	const kind = ownName(view, agent);
	const own = (option: Option) => {
		const account = view.tables.account.get(option.value);
		return account !== undefined && accountKindNameIn(view, account) === kind;
	};
	const name = deviceName(view, device);
	return [
		...options.filter(own),
		...options.filter((option) => !own(option)),
		...missingVendors(view, device).map((vendor) => ({
			value: `sign-in:${vendor}`,
			label: kindName(vendor),
			detail: t("Not signed in on {{names}}", { names: name }),
			disabled: true,
		})),
	];
};

/** The pick that moves the agent to a folder you type. */
export const MOVE_FOLDER = "*folder";

/** The picks that have MaxHQ make a place there first. */
const MAKE_PICKS: Readonly<Record<PlacePick, string>> = {
	container: "*container",
	checkout: "*checkout",
};

/** What to ask about making a place, when the agent's project isn't there. */
export type MakeWanted = {
	/** Stands for the rest, so an answer is kept with what it's for. */
	readonly key: string;
	/** The device that runs the app, which asks. */
	readonly home: DeviceId;
	readonly agent: AgentId;
	readonly from: DeviceId;
	readonly to: DeviceId;
	readonly account: AccountId;
	readonly model: string | null;
};

/** What the device said it could make, or why nothing, for one `MakeWanted`. */
export type MakeLook = {
	readonly for: string;
	readonly offer: MakeOffer | null;
	readonly reason: string | null;
};

const projectOf = (view: ViewState, workspace: Workspace) =>
	workspace.project === null ? undefined : view.tables.project.get(workspace.project);

/**
 * The folders on `device` an agent can move to: your projects' main folders
 * by name, then the folders in no project by path, then one you type, such
 * as a worktree's.
 */
export const movePlaceOptions = (view: ViewState, device: DeviceId): Option[] => {
	const homes = dispatcherHomes(view);
	const here = mainFolders(
		view,
		ownPlaces(view).filter((w) => w.device === device && !homes.has(w.id))
	);
	const checkouts = here
		.flatMap((w) => {
			const project = projectOf(view, w);
			return project ? [{ w, name: project.name }] : [];
		})
		.sort((a, b) => a.name.localeCompare(b.name) || a.w.id.localeCompare(b.w.id))
		.map(({ w, name }) => ({
			value: w.id,
			label: name,
			detail: workspaceWhere(w),
			group: t("Projects"),
		}));
	const folders = here
		.filter((w) => projectOf(view, w) === undefined)
		.sort((a, b) => workspaceWhere(a).localeCompare(workspaceWhere(b)))
		.map((w) => ({
			value: w.id,
			label: workspaceName(w),
			detail: workspaceWhere(w),
			group: t("Folders"),
		}));
	return [
		...checkouts,
		...folders,
		{
			value: MOVE_FOLDER,
			label: t("Another folder…"),
			detail: t("Type its path on {{device}}", { device: deviceName(view, device) }),
			group: t("Folders"),
		},
	];
};

// A clone URL in one form, so the https, SSH and bare forms of one
// repository match.
const repoKey = (repo: string): string =>
	repo
		.trim()
		.toLowerCase()
		.replace(/^[a-z+]+:\/\//, "")
		.replace(/^[^@/]+@/, "")
		.replace(/^([^/:]+):/, "$1/")
		.replace(/\.git$/, "")
		.replace(/\/+$/, "");

/**
 * The one of `places` that checks out the same repository as `project`:
 * that project's checkout first, then one with the same remote. A worktree
 * made for another agent comes only when nothing else does.
 */
export const sameRepoIn = (
	view: ViewState,
	project: ProjectId,
	places: readonly Workspace[]
): Workspace | undefined => {
	const repo = view.tables.project.get(project)?.repo;
	const key = repo ? repoKey(repo) : null;
	const sameRemote = (w: Workspace) => {
		const theirs = projectOf(view, w)?.repo;
		return key !== null && theirs != null && repoKey(theirs) === key;
	};
	const found = mainFoldersFirst(view, places);
	return found.find((w) => w.project === project) ?? found.find(sameRemote);
};

/**
 * The folder on `device` that checks out the same repository as the
 * agent's folder: the same project's checkout first, then one with the
 * same remote. Null when there's none.
 */
export const sameRepoPlace = (
	view: ViewState,
	agent: Agent,
	device: DeviceId
): WorkspaceId | null => {
	const workspace = view.tables.workspace.get(agent.workspace);
	const project = workspace ? projectOf(view, workspace) : undefined;
	if (!project) return null;
	const places = movePlaceOptions(view, device).flatMap((option) => {
		const w = view.tables.workspace.get(option.value);
		return w ? [w] : [];
	});
	return sameRepoIn(view, project.id, places)?.id ?? null;
};

/** The tasks that follow a moved agent: the ones the Mac that moves it keeps. */
export const followingTasks = (view: ViewState, agent: Agent): number => {
	const home = dispatcherDevice(view);
	return tasksTargeting(view, agent.id).filter((task) => task.home === home).length;
};

// The picks for `modes` on `device` under `vendor`, each saying where it
// comes from: `ran`, the agent's mode now, or the device's default.
const modeOptions = (
	view: ViewState,
	device: DeviceId,
	vendor: Vendor,
	ran: PermissionMode,
	modes: readonly PermissionMode[]
): Option[] => {
	const now = runnable(vendor, ran);
	const there = startingMode(view, device, vendor);
	const name = deviceName(view, device);
	return modes.map((mode) => ({
		value: mode,
		label: MODE_LABEL[mode],
		detail:
			mode === now && mode === there
				? t("Its mode now and {{device}}'s default", { device: name })
				: mode === now
					? t("Its mode now")
					: t("{{device}}'s default", { device: name }),
	}));
};

/** What you picked in the Move dialog. Unset fields take their default. */
export type MoveChoices = {
	readonly device: DeviceId | null;
	readonly account: AccountId | null;
	/** Unset keeps the agent's model when it stays on its vendor, else the default. */
	readonly model: string | null;
	/** A workspace there, or `MOVE_FOLDER` for a folder you type. */
	readonly place: string | null;
	/** The folder's absolute path, for `MOVE_FOLDER`. */
	readonly path: string;
	/** Unset takes the lower of its mode now and the device's default. */
	readonly mode: PermissionMode | null;
};

/** The Move dialog before you pick anything. */
export const NO_MOVE_CHOICES: MoveChoices = {
	device: null,
	account: null,
	model: null,
	place: null,
	path: "",
	mode: null,
};

/** The Move dialog as it stands. */
export type MoveForm = {
	readonly devices: readonly Option[];
	readonly device: DeviceId | null;
	readonly accounts: readonly Option[];
	readonly account: Account | undefined;
	/** The vendors not signed in on the device, each a way to sign in there. */
	readonly missing: readonly SignInVendor[];
	readonly models: readonly Option[];
	/** The model shown, empty for the account's default when it lists none. */
	readonly model: string;
	readonly places: readonly Option[];
	/** The workspace or `MOVE_FOLDER` picked, or null before there's one. */
	readonly place: string | null;
	/** The modes it can run in there, the lower first. */
	readonly modes: readonly Option[];
	/** The mode it runs in there, or null before there's an account. */
	readonly mode: PermissionMode | null;
	/** What the move does, a sentence each. */
	readonly lines: readonly string[];
	/** Whether a turn runs that the move stops first. */
	readonly stop: boolean;
	/** The confirm button's words: Stop and move while a turn runs. */
	readonly action: string;
	/** Why it can't move yet, or null when it can. */
	readonly problem: string | null;
	/** Where it goes, once nothing is in the way. */
	readonly to: MoveTo | null;
	/** Set when the project isn't there, to ask what could be made. */
	readonly wanted: MakeWanted | null;
	/** What gets made first, when the place picked has to be. */
	readonly makes: MoveFormMakes | null;
};

/** What the dialog says of a place that gets made first. */
export type MoveFormMakes = {
	readonly place: NewPlace;
	/** What becomes of the work in the agent's folder, which the move is held to. */
	readonly work: MoveWork;
	/** What it is, why it's recommended and when it goes again. */
	readonly lines: readonly string[];
	/** What the device is short of then. You may pass it. */
	readonly warnings: readonly string[];
	/** Everything about it. */
	readonly facts: readonly { readonly label: string; readonly value: string }[];
};

/** The offer's places as picks, over the folders there. */
const makeOptions = (offer: MakeOffer | null): Option[] =>
	(offer?.options ?? []).map(({ place }) => ({
		value: MAKE_PICKS[place.kind.kind],
		label: place.kind.kind === "container" ? t("New container") : t("New checkout"),
		detail: place.kind.kind === "container" ? place.kind.name : place.kind.folder,
		group: t("Make it there"),
	}));

/** What a move says of a folder where everything is committed and pushed. */
const NO_WORK: MoveWork = { commits: 0, files: 0, ignored: 0, bytes: 0 };

/** The kind of place a pick has made, or null for one that's there. */
const kindPicked = (place: string | null): PlacePick | null =>
	place === MAKE_PICKS.container
		? "container"
		: place === MAKE_PICKS.checkout
			? "checkout"
			: null;

const formMakes = (
	offer: MakeOffer | null,
	place: string | null,
	from: string,
	there: string
): MoveFormMakes | null => {
	const kind = kindPicked(place);
	const option = kind ? pickedPlace(offer, kind) : null;
	if (!offer || !option) return null;
	const why = offer.options[0] === option ? whyLine(offer) : null;
	const room = option.check.room;
	return {
		place: option.place,
		work: option.work ?? NO_WORK,
		lines: [makesLine(option.place, there), ...(why ? [why] : []), makesNote()],
		warnings: (room?.short ?? []).flatMap(
			(short) => placeShort(short, room!, option.place, there) ?? []
		),
		facts: placeFacts(option.place, from),
	};
};

const firstUsable = (options: readonly Option[], picked: string | null): string | null =>
	options.find((o) => o.value === picked && !o.disabled)?.value ??
	options.find((o) => !o.disabled)?.value ??
	null;

/**
 * What the move does, a sentence each, for an agent going to `device` under
 * `account`. `work` is what both devices said of the work in its folder, or
 * none while nobody looked, or when the Mac's `maxd` leaves it behind.
 * `makes` is the place that gets made first, when one is.
 */
export const moveLines = (
	view: ViewState,
	agent: Agent,
	device: DeviceId | null,
	account: Account | undefined,
	work: MoveWork | null = null,
	makes: NewPlace | null = null
): string[] => {
	const from = agentDevice(view, agent);
	const fromName = from === null ? t("Unknown device") : deviceName(view, from);
	const workspace = view.tables.workspace.get(agent.workspace);
	const follow = followingTasks(view, agent);
	const there = device === null ? "" : deviceName(view, device);
	const files =
		work !== null
			? workLines(work, fromName, there, makes?.code.from === "device").lines
			: [
					workspace
						? t("Files and uncommitted changes in {{folder}} stay on {{device}}.", {
								folder: workspaceName(workspace),
								device: fromName,
							})
						: t("Files and uncommitted changes stay on {{device}}.", {
								device: fromName,
							}),
				];
	return [
		workGoes(work)
			? t("A summary of the conversation carries over, and the work in its folder.")
			: t("Only a summary of the conversation carries over."),
		...files,
		t("This agent stops and settles on {{device}}.", { device: fromName }),
		...(inTurn(agent) ? [t("Its current turn stops.")] : []),
		...(account && accountKindNameIn(view, account) !== ownName(view, agent)
			? [
					t("It goes on with {{vendor}} on {{device}}.", {
						vendor: accountKindNameIn(view, account),
						device: there,
					}),
				]
			: []),
		...(follow > 0 ? [`${followLine(follow)}.`] : []),
	];
};

/** The Move dialog for an agent, from what you picked. */
export const moveForm = (
	view: ViewState,
	agent: Agent,
	choices: MoveChoices,
	now: number,
	look: MakeLook | null = null
): MoveForm => {
	const devices = moveDeviceOptions(view, agent);
	const device = firstUsable(devices, choices.device);
	const accounts =
		device === null ? [] : moveAccountOptions(view, agent, device, now, choices.account);
	const accountId = firstUsable(accounts, choices.account);
	const picked = accountId === null ? undefined : view.tables.account.get(accountId);
	const sameKind =
		picked !== undefined && accountKind(picked) === agentKind(agent, view.tables.account);
	const wanted = choices.model ?? (sameKind ? agent.model : null);
	// A local account sends its model always, and its picker names the
	// account with the model, so picking one can move to another server.
	const local =
		picked && device !== null && isLocalAccount(picked)
			? resolveLocal(view, device, picked, wanted)
			: null;
	const account = local?.account ?? picked;
	// The Local entry stands for the server's account the model pick moved to.
	const shownAccounts =
		account && account.id !== accountId
			? accounts.map((o) => (o.value === accountId ? { ...o, value: account.id } : o))
			: accounts;
	const listed = modelsOf(view, account);
	const model = local ? local.model : listed.some((m) => m.id === wanted) ? wanted : null;
	const same = device === null ? null : sameRepoPlace(view, agent, device);
	const home = dispatcherDevice(view);
	const from = agentDevice(view, agent);
	const project = view.tables.workspace.get(agent.workspace)?.project ?? null;
	const toMake: MakeWanted | null =
		device !== null &&
		account &&
		same === null &&
		project !== null &&
		home !== null &&
		from !== null &&
		makesPlaces(view, home) &&
		makesPlaces(view, device)
			? {
					key: [agent.id, device, account.id, model ?? ""].join(" "),
					home,
					agent: agent.id,
					from,
					to: device,
					account: account.id,
					model,
				}
			: null;
	const looked = toMake !== null && look?.for === toMake.key ? look : null;
	const offer = looked?.offer ?? null;
	const places =
		device === null ? [] : [...makeOptions(offer), ...movePlaceOptions(view, device)];
	const place = places.some((o) => o.value === choices.place)
		? choices.place
		: (same ?? makeOptions(offer)[0]?.value ?? null);
	const path = choices.path.trim();
	const ran = agentMode(view, agent, agentDevice(view, agent));
	const modes = device === null || !account ? [] : movedModes(view, device, account.vendor, ran);
	const mode = modes.find((m) => m === choices.mode) ?? modes[0] ?? null;
	const stop = inTurn(agent);
	const name = device === null ? "" : deviceName(view, device);
	const makes = formMakes(offer, place, from === null ? "" : deviceName(view, from), name);
	const problem =
		moveBlocked(view, agent) ??
		(device === null
			? t("No other device can take it now.")
			: !account
				? t("Sign in on {{device}} first.", { device: name })
				: place === null
					? toMake !== null && looked === null
						? t("Checking what MaxHQ could make on {{device}}…", { device: name })
						: (looked?.reason ?? t("Pick a folder on {{device}}.", { device: name }))
					: place === MOVE_FOLDER && !isAbsolutePath(path)
						? t("Type the folder's full path, starting with /")
						: null);
	const to: MoveTo | null =
		problem === null && device !== null && account && place !== null
			? {
					device,
					account: account.id,
					model,
					place:
						place === MOVE_FOLDER
							? { type: "folder", path }
							: {
									type: "workspace",
									workspace: makes?.place.workspace ?? place,
								},
					mode,
				}
			: null;
	return {
		devices,
		device,
		accounts: shownAccounts,
		account,
		missing: device === null ? [] : missingVendors(view, device),
		models: modelOptions(view, account),
		model: local
			? (shownLocalModel(local.account, local.model) ?? "")
			: (model ?? listed.find((m) => m.default)?.id ?? listed[0]?.id ?? ""),
		places,
		place,
		modes:
			device === null || !account
				? []
				: modeOptions(view, device, account.vendor, ran, modes),
		mode,
		lines: moveLines(view, agent, device, account),
		stop,
		action: makes ? t("Make it and move") : stop ? t("Stop and move") : t("Move"),
		problem,
		to,
		wanted: toMake,
		makes,
	};
};

/** What a moved agent's banner says, and the agent on the other side. */
export type MovedBanner = {
	/** Moved to another device, or moved here from one. */
	readonly way: "to" | "from";
	readonly title: string;
	readonly detail: string;
	/** The agent on the other device, when the view still has it. */
	readonly other: AgentId | null;
};

/** The banner of an agent that moved away or moved here, or null for one that didn't. */
export const movedBanner = (view: ViewState, agent: Agent): MovedBanner | null => {
	const { to, from } = agent.moved ?? {};
	const at = to ?? from;
	if (!at) return null;
	const device = deviceName(view, at.device);
	const other = view.tables.agent.has(at.agent) ? at.agent : null;
	return to
		? {
				way: "to",
				title: t("Moved to {{device}}", { device }),
				detail: t(
					"This agent stopped. It goes on as a new agent on {{device}}, from a summary of this conversation.",
					{ device }
				),
				other,
			}
		: {
				way: "from",
				title: t("Moved from {{device}}", { device }),
				detail: agent.moved?.work
					? t(
							"It started from a summary of the conversation there. Its unpushed commits and uncommitted changes came along, and the old folder on {{device}} stays as it was.",
							{ device }
						)
					: t(
							"It started from a summary of the conversation there. Files and uncommitted changes stayed on {{device}}.",
							{ device }
						),
				other,
			};
};
