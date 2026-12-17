// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a project's new worktrees get on a device: the kinds of file that
// git ignores and come along anyway, whether those also go to another
// device with an agent that moves there, and a command that runs in each
// first. Each device that has the project in a folder keeps its own. They save
// apart from the project's other settings, and maxd says in words what it
// won't keep.

import { useServices, useView } from "@/app/services";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { DeviceId, ProjectId } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { useProjectWorktrees } from "@maxhq/shared/settings/use-worktrees";
import { deviceName } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";

import { FIELD, PRIMARY, Row, SECONDARY, Section, StatusNote } from "./controls";

/** The card's labels, for the settings search and the guide. */
export const PROJECT_WORKTREE_TERMS: readonly string[] = [
	"Worktrees",
	"Ignored files that come along",
	"Take them along when an agent moves",
	"Setup command",
];

const BLOCK =
	"flex flex-col gap-1.5 border-t border-sidebar-border px-4 py-3 first:border-t-0 first:pt-1.5";
const SUB = "text-xs text-muted-foreground";

/** The card for one device, or nothing when the project's folder there isn't a git checkout. */
export const ProjectWorktrees = ({ project, device }: { project: ProjectId; device: DeviceId }) => {
	useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const now = useNow(5000);
	const name = deviceName(view, device);
	const live = isLive(view, device, now);
	const projectName = view.tables.project.get(project)?.name ?? project;
	const form = useProjectWorktrees(source, view, project, device);
	if (!form.shows) return null;
	const { knows, draft, set } = form;
	const off = !live || !knows;

	return (
		<Section
			title={translate("Worktrees on {{name}}", { name })}
			label={translate("{{projectName}} worktrees on {{name}}", { projectName, name })}
			hint={
				!live
					? translate("Connect to {{name}} to change it", { name })
					: translate("Kept on the device")
			}
		>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (!off) void form.save();
				}}
			>
				{knows ? null : (
					<p className={cn(SUB, "px-4 pb-2.5")}>
						{translate("{{name}}'s maxd is too old for these. Update it first.", {
							name,
						})}
					</p>
				)}
				<label className={BLOCK}>
					<span className="text-[12.5px] text-foreground">
						{translate("Ignored files that come along")}
					</span>
					<span className={SUB}>
						{translate(
							"A new worktree has the files git tracks. These kinds of file that git ignores are copied in too, one on each line. * stands for anything, so *.pem is any file that ends that way. A line with a / is a path from the top of the repository. Empty copies none."
						)}
					</span>
					<textarea
						aria-label={translate("Ignored files that come along")}
						value={draft.copy}
						onChange={(e) => set({ copy: e.target.value })}
						rows={Math.min(8, Math.max(4, draft.copy.split("\n").length))}
						spellCheck={false}
						autoComplete="off"
						autoCorrect="off"
						autoCapitalize="off"
						disabled={off}
						className={cn(
							FIELD,
							"h-auto resize-none py-2 font-mono text-xs leading-normal"
						)}
					/>
				</label>
				{form.moves ? (
					<Row
						title={translate("Take them along when an agent moves")}
						sub={translate(
							"When an agent moves to another of your devices and its work goes along, these files do too, into its new worktree. They often hold keys and passwords, which are then on both devices. Off unless you turn it on."
						)}
					>
						<Switch
							aria-label={translate("Take them along when an agent moves")}
							checked={draft.move}
							onCheckedChange={(move) => set({ move })}
							disabled={off}
						/>
					</Row>
				) : null}
				<label className={BLOCK}>
					<span className="text-[12.5px] text-foreground">
						{translate("Setup command")}
					</span>
					<span className={SUB}>
						{translate(
							"Runs once at the top of each new worktree, before its agent starts. It runs as you, outside the agent's sandbox. If it fails, the agent starts anyway and its conversation says so."
						)}
					</span>
					<input
						aria-label={translate("Setup command")}
						value={draft.setup}
						onChange={(e) => set({ setup: e.target.value })}
						placeholder={translate("Such as pnpm install")}
						spellCheck={false}
						autoComplete="off"
						autoCorrect="off"
						autoCapitalize="off"
						disabled={off}
						className={cn(FIELD, "font-mono text-xs")}
					/>
				</label>
				<div className="flex items-center justify-end gap-3 border-t border-sidebar-border px-4 py-2.5">
					<StatusNote note={form.note} />
					<button
						type="button"
						className={SECONDARY}
						disabled={off || !form.resets}
						onClick={form.reset}
					>
						{translate("Reset to default")}
					</button>
					<button
						type="submit"
						className={PRIMARY}
						disabled={off || !form.changed || form.busy}
					>
						{translate("Save")}
					</button>
				</div>
			</form>
		</Section>
	);
};
