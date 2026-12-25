// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a project's menu offers, from the ⋯ on its header or a right-click
// anywhere on it. New agent does what the + on the header does. Pull
// requests is here for a project whose entry doesn't show, because it has
// no PRs yet, and only where a GitHub App reaches it, or for a project on
// GitLab, as Merge requests, where a device signed in to its host reads
// it. New note is here
// while this Mac can write the project's notes, as it is on the Notes
// entry's right-click. A place that isn't a project of yours offers to
// become one first, and to be ignored, which hides it for good.

import { useI18n } from "@maxhq/shared/i18n";

import {
	CopyPlus,
	Eye,
	EyeOff,
	FolderMinus,
	FolderPlus,
	GitPullRequest,
	NotebookPen,
	Plus,
	Settings,
} from "lucide-react";
import type { ReactElement } from "react";

import { type Services, useServices, useUi, useView } from "@/app/services";
import { MenuItem, RightClickMenu } from "@/components/ui/menu";
import { openNewAgent } from "@/new-agent/store";
import { createNote } from "@/notes/queries";
import { NotifySubmenu } from "@/notify/notify-submenu";
import { openSettings } from "@/settings/store";
import { openCopyProject } from "@/workspaces/copy-store";
import type { Project, ProjectId } from "@maxhq/shared/bindings";
import { projectForge } from "@maxhq/shared/forge/sign-ins";
import { forgeTerms } from "@maxhq/shared/forge/terms";
import { useNow } from "@maxhq/shared/lib/clock";
import { pickProjectNotify, projectNotify } from "@maxhq/shared/notices/quiet";
import { pullsReach } from "@maxhq/shared/pulls/app";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";
import { notesReach } from "@maxhq/shared/view/notes";
import { keepsProjects } from "@maxhq/shared/view/own-projects";
import { canHideProjects } from "@maxhq/shared/view/select";

import { ROW_CLOCK_MS } from "./clock";
import { setHidden } from "./hidden-projects";
import { noticesOf } from "./notices";
import { setOwn } from "./other-places";

/** Makes a note in `project` and opens it, or says under the list why it couldn't. */
export const startNote = (services: Services, project: ProjectId) =>
	void createNote(services, project).then((failure) => {
		if (failure !== null) showFailure(noticesOf(services), failure);
	});

/** New note, the same in every menu that offers it. */
export const NewNoteItem = ({ project }: { project: ProjectId }) => {
	const { t } = useI18n();

	const services = useServices();
	return (
		<MenuItem
			icon={NotebookPen}
			label={t("New note")}
			onClick={() => startNote(services, project)}
		/>
	);
};

/**
 * The menu's items, the same from the ⋯ and from a right-click. They read
 * the clock themselves, as they show only while the menu is open, so the
 * project's group needn't take the time.
 */
export const ProjectMenuItems = ({
	project,
	hidden,
	other = false,
}: {
	project: Project;
	hidden: boolean;
	/** Whether it's one of the other places rather than a project of yours. */
	other?: boolean;
}) => {
	const { t } = useI18n();

	const services = useServices();
	const now = useNow(ROW_CLOCK_MS);
	const view = useView((s) => s.view);
	const openPulls = useUi((s) => s.openPulls);
	const notify = projectNotify(view, project.id);
	return (
		<>
			{other ? (
				<MenuItem
					icon={FolderPlus}
					label={t("Add to your projects")}
					onClick={() => void setOwn(services, project, true)}
				/>
			) : null}
			<MenuItem
				icon={Plus}
				label={t("New agent")}
				onClick={() => openNewAgent(services, project.id)}
			/>
			{pullsReach(view, project, now) ? (
				<MenuItem
					icon={GitPullRequest}
					label={forgeTerms(projectForge(view, project)).list}
					onClick={() => openPulls(project.id)}
				/>
			) : null}
			{notesReach(view, project.id).readOnly ? null : <NewNoteItem project={project.id} />}
			<MenuItem
				icon={CopyPlus}
				label={t("Copy to another device…")}
				onClick={() => openCopyProject(services, { project: project.id })}
			/>
			{canHideProjects(view) ? (
				<MenuItem
					icon={hidden ? Eye : EyeOff}
					label={other ? t("Ignore") : hidden ? t("Show project") : t("Hide project")}
					onClick={() => void setHidden(services, project, !hidden)}
				/>
			) : null}
			{!other && keepsProjects(view) ? (
				<MenuItem
					icon={FolderMinus}
					label={t("Move to Other places")}
					onClick={() => void setOwn(services, project, false)}
				/>
			) : null}
			{notify ? (
				<NotifySubmenu
					choices={notify.choices}
					picked={notify.picked}
					onPick={(level) =>
						void pickProjectNotify(
							services.source,
							project.id,
							notify.devices,
							level
						).then((failure) => {
							if (failure !== null) showFailure(noticesOf(services), failure);
						})
					}
				/>
			) : null}
			<MenuItem
				icon={Settings}
				label={t("Project settings…")}
				onClick={() => openSettings(services, { kind: "project", project: project.id })}
			/>
		</>
	);
};

/** Opens the project's menu from a right-click on `children`. */
export const ProjectContextMenu = ({
	project,
	hidden,
	other,
	children,
}: {
	project: Project;
	hidden: boolean;
	other: boolean;
	children: ReactElement;
}) => {
	useI18n();
	return (
		<RightClickMenu
			items={<ProjectMenuItems project={project} hidden={hidden} other={other} />}
		>
			{children}
		</RightClickMenu>
	);
};
