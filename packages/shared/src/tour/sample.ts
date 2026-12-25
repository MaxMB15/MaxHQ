// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The small project the first tour starts an agent in: a folder with one
// web page, which the app makes once you agree and takes away again when
// you like, and the task the agent gets there. The desktop app's sample.rs
// writes the folder and keeps the same names.

import type { Account, Agent, DeviceId, ModelChoice, ProjectId, Task, Vendor } from "../bindings";
import { nameOf } from "../folders/path";
import { t } from "../i18n";
import { type Choices, emptyChoices } from "../new-agent/spec";
import { blockingWindow } from "../status/usage";
import { all, type ViewState } from "../view/replica";
import { modelsOf } from "../view/select";

import { setupRows } from "./setup";

/** A sample project the app made. */
export type SampleProject = {
	/** Its folder. */
	readonly path: string;
	/** Whether it's a git repository, which showing changes needs. */
	readonly git: boolean;
};

/** What the folder is called. A second one gets a number after it. */
export const SAMPLE_NAME = "maxhq-sample";

/** The page in it, which the first task changes. */
export const SAMPLE_PAGE = "index.html";

/** What the sample's project goes by in the sidebar: its folder's name. */
export const sampleName = (sample: SampleProject | null): string =>
	sample ? nameOf(sample.path) : SAMPLE_NAME;

const FOLDER = new RegExp(`^${SAMPLE_NAME}(-\\d+)?$`);

/** Whether a folder is one the tour made, by its name. */
export const isSampleFolder = (path: string): boolean => FOLDER.test(nameOf(path));

/** The agents MaxHQ runs in the sample project at `path` on `device`, the newest first. */
export const sampleAgents = (view: ViewState, device: DeviceId, path: string): Agent[] =>
	all(view, "agent")
		.filter((agent) => {
			if (agent.parent !== null || agent.control !== "held") return false;
			const place = view.tables.workspace.get(agent.workspace);
			return (
				place?.device === device &&
				place.location.type === "folder" &&
				place.location.path === path
			);
		})
		.sort((a, b) => b.started_at - a.started_at);

/** The scheduled tasks of `device` that run in the sample project at `path`, or in its agents. */
export const sampleTasks = (view: ViewState, device: DeviceId, path: string): Task[] => {
	const agents = new Set(sampleAgents(view, device, path).map(({ id }) => id));
	return (view.tables.device_tasks.get(device)?.tasks ?? []).filter(({ target }) => {
		if (target.type === "agent") return agents.has(target.agent);
		if (target.spec.place.type === "folder") return target.spec.place.path === path;
		const place = view.tables.workspace.get(target.spec.place.workspace)?.location;
		return place?.type === "folder" && place.path === path;
	});
};

/** The project the sample folder is, or null when it isn't on your list. */
export const sampleProject = (
	view: ViewState,
	device: DeviceId,
	path: string
): ProjectId | null => {
	const project = [...view.tables.workspace.values()].find(
		({ device: on, location }) =>
			on === device && location.type === "folder" && location.path === path
	)?.project;
	const listed = all(view, "hidden_projects").some((list) =>
		list.own?.some((one) => one.project === project)
	);
	return project && listed ? project : null;
};

/**
 * What the tour asks the first agent. It names the file and the words, so
 * a small model does it in one turn, and it's an edit, so an agent that
 * asks first has something to ask.
 */
export const sampleTask = (): string =>
	t("Change the heading in {{page}} from Hello to Welcome. Change nothing else.", {
		page: SAMPLE_PAGE,
	});

// What each vendor calls its small models.
const SMALL: Readonly<Record<Vendor, RegExp | null>> = {
	claude: /haiku/i,
	codex: /mini|nano|spark/i,
	cursor: /composer|mini|flash|haiku/i,
	acp: null,
};

/** The smallest model a login lists, by its name, or null to leave it to the CLI. */
export const smallModel = (vendor: Vendor, models: readonly ModelChoice[]): ModelChoice | null => {
	const small = SMALL[vendor];
	return (small && models.find(({ id, label }) => small.test(`${id} ${label}`))) ?? null;
};

/** The login on `device` the tour's agent runs as: the first that's signed in and has usage left. */
export const sampleAccount = (view: ViewState, device: DeviceId): Account | null => {
	const ready = setupRows(view, device).flatMap((row) =>
		row.state === "ready" && row.account ? [row.account] : []
	);
	return ready.find((account) => !blockingWindow(account)) ?? ready[0] ?? null;
};

/** The small model the tour's agent runs on, or null for its CLI's default. */
export const sampleModel = (view: ViewState, device: DeviceId): ModelChoice | null => {
	const account = sampleAccount(view, device);
	return account && smallModel(account.vendor, modelsOf(view, account));
};

/**
 * What the New agent form holds as the tour opens it: the sample's folder,
 * the task, a small model at a low level, and Ask first, so the agent asks
 * before it edits.
 */
export const sampleChoices = (view: ViewState, device: DeviceId, path: string): Choices => {
	const account = sampleAccount(view, device);
	const model = sampleModel(view, device);
	return {
		...emptyChoices(),
		place: "folder",
		device,
		path,
		account: account?.id ?? null,
		model: model?.id ?? null,
		effort: model?.efforts?.includes("low") ? "low" : null,
		mode: "ask",
		first: sampleTask(),
	};
};
