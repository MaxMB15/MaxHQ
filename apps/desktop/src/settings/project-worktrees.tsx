// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a project's new worktrees get on a device: the kinds of file that
// git ignores and come along anyway, and a command that runs in each first.
// Each device that has the project in a folder keeps its own. They save
// apart from the project's other settings, and maxd says in words what it
// won't keep.

import { useState } from "react";

import { useServices, useView } from "@/app/services";
import { cn } from "@/lib/utils";
import type { DeviceId, ProjectId } from "@maxhq/shared/bindings";
import { useInCheckout } from "@maxhq/shared/folders/checkout";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	sameKit,
	type WorktreeDraft,
	worktreeDraftOf,
	worktreeFolderOn,
	worktreeKitOf,
} from "@maxhq/shared/settings/worktrees";
import { deviceName } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";
import {
	DEFAULT_WORKTREE_KIT,
	makesWorktrees,
	worktreeKitOn,
} from "@maxhq/shared/workspaces/worktrees";

import { FIELD, PRIMARY, SECONDARY, Section, StatusNote } from "./controls";
import { failureOf, type Note } from "./result";

/** The card's labels, for the settings search and the guide. */
export const PROJECT_WORKTREE_TERMS: readonly string[] = [
	"Worktrees",
	"Ignored files that come along",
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
	const knows = makesWorktrees(view, device);
	const off = !live || !knows;
	const projectName = view.tables.project.get(project)?.name ?? project;
	const remote = view.tables.project.get(project)?.repo != null;
	const inside = useInCheckout(source, remote ? null : worktreeFolderOn(view, project, device));
	const kept = worktreeKitOn(view, project, device);
	const current = worktreeDraftOf(kept);
	// What you typed, kept until the device reports something new.
	const [edit, setEdit] = useState<{ draft: WorktreeDraft; from: string } | null>(null);
	const [note, setNote] = useState<Note | null>(null);
	const [busy, setBusy] = useState(false);
	if (!remote && inside !== true) return null;
	const from = JSON.stringify(kept);
	const draft = edit && edit.from === from ? edit.draft : current;
	const kit = worktreeKitOf(draft);
	const set = (change: Partial<WorktreeDraft>) => {
		setNote(null);
		setEdit({ draft: { ...draft, ...change }, from });
	};
	const changed = !sameKit(kit, kept);

	const save = async () => {
		if (off || !changed || busy) return;
		setBusy(true);
		setNote({ text: translate("Saving"), error: false });
		try {
			const failure = failureOf(await source.setProjectWorktrees(device, project, kit));
			setNote(
				failure
					? { text: failure, error: true }
					: { text: translate("Saved"), error: false }
			);
		} catch (error) {
			console.warn(translate("Couldn't save the worktree settings"), error);
			setNote({ text: translate("Couldn't save it. Try again."), error: true });
		} finally {
			setBusy(false);
		}
	};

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
					void save();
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
					<StatusNote note={note} />
					<button
						type="button"
						className={SECONDARY}
						disabled={off || sameKit(kit, DEFAULT_WORKTREE_KIT)}
						onClick={() => set(worktreeDraftOf(DEFAULT_WORKTREE_KIT))}
					>
						{translate("Reset to default")}
					</button>
					<button type="submit" className={PRIMARY} disabled={off || !changed || busy}>
						{translate("Save")}
					</button>
				</div>
			</form>
		</Section>
	);
};
