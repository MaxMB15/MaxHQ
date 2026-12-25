// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The pickers that say where a new agent runs and as what: the project or
// a local folder, the workspace or device, the login, model, effort and
// mode. The new agent form and a scheduled task's editor both start agents
// from them; only the form offers the effort and to clone a repository first.

import type { PermissionMode } from "@maxhq/shared/bindings";
import {
	agentOptions,
	localPickerOptions,
	opensLocalSetup,
} from "@maxhq/shared/local-models/picker";
import { entryOf, modelChoice } from "@maxhq/shared/local-models/select";
import {
	type Choices,
	deviceOptions,
	modelOptions,
	modeOptions,
	type Option,
	projectOptions,
	type Resolved,
	runsOnPick,
	runsOnValue,
	IN_WORKTREE,
	workspaceOptions,
	worktreeOptions,
} from "@maxhq/shared/new-agent/spec";
import { isLocalAccount } from "@maxhq/shared/status/agent-kind";
import type { ViewState } from "@maxhq/shared/view/replica";
import { useServices } from "@/app/services";
import { NewerCliLine } from "@/clis/cli-lines";
import { cn } from "@/lib/utils";
import { PathField } from "@/paths/path-field";
import { pickMode } from "@/settings/auto-consent";
import { openSettings } from "@/settings/store";

import { Picker } from "./picker";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

// The place picker's entry for a folder, which no project ID can match.
const FOLDER = "*folder";
/** Its entry for a repository no device has yet. */
const CLONE = "*clone";

/** The look of the form's text fields. */
export const AGENT_FIELD =
	"w-full rounded-[7px] border border-border bg-subpanel px-2.5 text-[12.5px] text-foreground outline-none placeholder:text-subtle-foreground focus:border-primary focus:shadow-focus";

/** The pickers for a new agent, with the folder's field when it runs in one. */
export const AgentPickers = ({
	view,
	choices,
	resolved: r,
	now,
	onPick,
	effort,
	clone,
	children,
}: {
	view: ViewState;
	choices: Choices;
	resolved: Resolved;
	now: number;
	onPick: (patch: Partial<Choices>) => void;
	/** The effort levels and the one picked, for a form that offers them. */
	effort?: { readonly options: readonly Option[]; readonly value: string };
	/** Whether the fields that clone a repository show instead of the rest, for a form that has them. */
	clone?: { readonly open: boolean; readonly show: (open: boolean) => void };
	/** What shows between the pickers and the folder's field. */
	children?: React.ReactNode;
}) => {
	useI18n();
	const services = useServices();
	const folder = r.place === "folder";
	const runsOn = runsOnValue(view, r.workspace);
	const local = r.account !== undefined && isLocalAccount(r.account);
	// A Local entry or model that isn't ready opens the device's Local models settings.
	const setUp = (value: string): boolean => {
		const setup = opensLocalSetup(value, r.device);
		if (!setup) return false;
		openSettings(services, {
			kind: "local-models",
			...(setup.device ? { device: setup.device } : {}),
		});
		return true;
	};
	const places: Option[] = [
		...projectOptions(view, r.project).map((o) => ({ ...o, group: "Projects" })),
		{
			value: FOLDER,
			label: translate("Use a local folder"),
			detail: translate("On any connected device"),
		},
		...(clone
			? [
					{
						value: CLONE,
						label: translate("Clone a repository…"),
						detail: translate("From GitHub, GitLab or any address"),
					},
				]
			: []),
	];
	const cloning = clone?.open ?? false;
	const place = (
		<Picker
			label={translate("Project")}
			value={cloning ? CLONE : folder ? FOLDER : (r.project ?? "")}
			options={places}
			onChange={(value) => {
				clone?.show(value === CLONE);
				if (value === FOLDER) onPick({ place: "folder" });
				else if (value !== CLONE)
					onPick({ place: "project", project: value, workspace: null });
			}}
			// The address takes the focus once its fields show.
			finalFocus={cloning ? () => false : undefined}
		/>
	);
	if (cloning)
		return (
			<>
				<div className="flex">{place}</div>
				{children}
			</>
		);
	return (
		<>
			<div className="flex flex-wrap gap-2">
				{place}
				{folder ? (
					<Picker
						label={translate("Device")}
						value={r.device ?? ""}
						options={deviceOptions(view)}
						onChange={(device) => onPick({ device })}
					/>
				) : (
					<Picker
						label={translate("Runs on")}
						value={runsOn}
						options={r.project ? workspaceOptions(view, r.project) : []}
						onChange={(value) =>
							onPick({ workspace: runsOnPick(view, r.project, value) })
						}
						disabled={!r.project}
					/>
				)}
				{!folder && r.project && runsOn === IN_WORKTREE ? (
					<Picker
						label={translate("Worktree")}
						value={r.workspace?.id ?? ""}
						options={worktreeOptions(view, r.project)}
						onChange={(workspace) => onPick({ workspace })}
						search={{
							label: translate("Search worktrees"),
							none: translate("No worktrees match"),
						}}
					/>
				) : null}
				<Picker
					label={translate("Agent")}
					value={r.account?.id ?? ""}
					options={
						r.device ? agentOptions(view, r.device, now, r.account?.id ?? null) : []
					}
					onChange={(account) => {
						if (!setUp(account)) onPick({ account });
					}}
					disabled={!r.device}
				/>
				<Picker
					label={translate("Model")}
					models
					value={r.shownModel ?? ""}
					options={
						local && r.device
							? localPickerOptions(view, r.device, entryOf(view, r.account!))
							: modelOptions(view, r.account)
					}
					onChange={(model) => {
						if (!setUp(model)) onPick(modelChoice(model));
					}}
				/>
				{effort && effort.options.length > 0 ? (
					<Picker
						label={translate("Effort")}
						value={effort.value}
						options={effort.options}
						onChange={(effort) => onPick({ effort })}
					/>
				) : null}
				<Picker
					label={translate("Mode")}
					value={r.mode}
					options={modeOptions(r.account?.vendor, r.account?.acp)}
					onChange={(picked) => {
						// Auto asks the first time you pick it.
						const mode = picked as PermissionMode;
						pickMode(services, mode, () => onPick({ mode }));
					}}
				/>
			</div>
			{r.account ? (
				<NewerCliLine account={r.account} workspace={r.workspace?.id ?? null} />
			) : null}
			{children}
			{folder ? (
				<PathField
					device={r.device}
					value={choices.path}
					onChange={(path) => onPick({ path })}
					label={translate("Folder")}
					title={translate("Choose the agent's folder")}
					placeholder={translate("/Users/you/code/project")}
					className={cn(AGENT_FIELD, "h-8")}
				/>
			) : null}
		</>
	);
};
