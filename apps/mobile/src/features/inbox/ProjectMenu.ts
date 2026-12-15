// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a project's menu offers, from the ⋯ on its group in the agent list,
// as the desktop's project menu does: a new agent in it, its notes, a new
// note while a device can take one, its pull requests where a GitHub App
// reaches it or its merge requests where its device is signed in to its
// GitLab, its workflow runs while it has any, the scheduled tasks, its
// skills, a copy to another device, hiding or showing it, and its settings.
// Hiding needs no switch: it only changes what the lists show.

import { t } from "@maxhq/shared/i18n";

import type { Project } from "@maxhq/shared/bindings";
import { pullsReach } from "@maxhq/shared/pulls/app";
import { setProjectHidden } from "@maxhq/shared/ui/hide-project";
import { notesEntry, remoteNotesReach } from "@maxhq/shared/view/notes";
import { canHideProjects } from "@maxhq/shared/view/select";
import { projectRuns } from "@maxhq/shared/workflow/select";

import type { ScreenProps } from "../../navigation";
import type { Services } from "../../services";
import { type Choice, choose } from "../../ui/choose";
import { openNewNote } from "../notes/NotesScreen";
import { projectPullsTitle } from "../pulls/pulls";
import { noticesOf } from "./notices";

type Navigation = ScreenProps<"Inbox">["navigation"];

/** The menu's entries, top to bottom; `hidden` is whether you hid the project. */
export const projectMenu = (
	services: Services,
	navigation: Navigation,
	project: Project,
	hidden: boolean
): Choice[] => {
	const { view } = services.view.getState();
	const id = project.id;
	const notes = notesEntry(view, id, remoteNotesReach(view, id));
	const choices: Choice[] = [
		{ label: t("New agent"), pick: () => navigation.navigate("NewAgent", { project: id }) },
		{ label: t("Notes"), pick: () => navigation.navigate("Notes", { project: id }) },
	];
	if (notes?.writable) {
		choices.push({
			label: t("New note"),
			pick: () =>
				void openNewNote(services, id, (note) =>
					navigation.navigate("Note", { project: id, note, made: true })
				),
		});
	}
	if (pullsReach(view, project, Date.now())) {
		choices.push({
			label: projectPullsTitle(view, project),
			pick: () => navigation.navigate("Pulls", { project: id }),
		});
	}
	if (projectRuns(view, id).length > 0) {
		choices.push({
			label: t("Workflows"),
			pick: () => navigation.navigate("Workflows", { project: id }),
		});
	}
	choices.push({ label: t("Scheduled tasks"), pick: () => navigation.navigate("Tasks") });
	choices.push({
		label: t("Skills"),
		pick: () => navigation.navigate("Skills", { project: id }),
	});
	choices.push({
		label: t("Copy to another device…"),
		pick: () => navigation.navigate("CopyProject", { project: id }),
	});
	if (canHideProjects(view)) {
		choices.push({
			label: hidden ? t("Show project") : t("Hide project"),
			pick: () => void setProjectHidden(noticesOf(services), project, !hidden),
		});
	}
	choices.push({
		label: t("Project settings…"),
		pick: () => navigation.navigate("ProjectSettings", { project: id }),
	});
	return choices;
};

/** Opens the project's menu in the app's sheet. */
export const openProjectMenu = (
	services: Services,
	navigation: Navigation,
	project: Project,
	hidden: boolean
): void => choose(project.name, projectMenu(services, navigation, project, hidden));

/** Opens the hidden projects, each with a way to show it again. */
export const openHiddenProjects = (services: Services, projects: readonly Project[]): void =>
	choose(
		t("Hidden projects"),
		projects.map((project) => ({
			label: t("Show project {{name}}", { name: project.name }),
			pick: () => void setProjectHidden(noticesOf(services), project, false),
		}))
	);
