// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a project's menu offers, from the ⋯ on its group in the agent list,
// as the desktop's project menu does: a new agent in it, its notes, a new
// note while a device can take one, its pull requests where a GitHub App
// reaches it or its merge requests where its device is signed in to its
// GitLab, its workflow runs while it has any, the scheduled tasks, its
// skills, a copy to another device, hiding or showing it, taking it out of
// your projects, which of its agents' notifications reach you, and its
// settings. A place that isn't yours offers first to become so, and to be
// ignored.
// Hiding needs no switch: it only changes what the lists show. Taking a
// project out of yours does, on each device that names it.

import { t } from "@maxhq/shared/i18n";

import type { Project } from "@maxhq/shared/bindings";
import { pickProjectNotify, projectNotify } from "@maxhq/shared/notices/quiet";
import { pullsReach } from "@maxhq/shared/pulls/app";
import { setProjectHidden, setProjectOwn, showProject } from "@maxhq/shared/ui/hide-project";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";
import { notesEntry, remoteNotesReach } from "@maxhq/shared/view/notes";
import { keepsProjects } from "@maxhq/shared/view/own-projects";
import { canHideProjects } from "@maxhq/shared/view/select";
import { projectRuns } from "@maxhq/shared/workflow/select";

import type { ScreenProps } from "../../navigation";
import type { Services } from "../../services";
import { type Choice, choose, showSheet } from "../../ui/choose";
import { openNewNote } from "../notes/NotesScreen";
import { gatedChoice, gatedPage, switchLine } from "../phone/switch-line";
import { notifyChoice } from "../notify/notify-choice";
import { projectPullsTitle } from "../pulls/pulls";
import { noticesOf } from "./notices";

type Navigation = ScreenProps<"Inbox">["navigation"];

const takeOut = (services: Services, project: Project) => ({
	label: t("Move to Other places"),
	pick: () => void setProjectOwn(noticesOf(services), project, false),
});

/**
 * The menu's entries, top to bottom; `hidden` is whether you hid the
 * project, `lets` whether this phone may take it out of yours, and `other`
 * whether it's one of the other places.
 */
export const projectMenu = (
	services: Services,
	navigation: Navigation,
	project: Project,
	hidden: boolean,
	lets: boolean,
	other = false
): Choice[] => {
	const { view } = services.view.getState();
	const id = project.id;
	const notes = notesEntry(view, id, remoteNotesReach(view, id));
	const choices: Choice[] = [
		...(other
			? [
					{
						label: t("Add to your projects"),
						pick: () => void setProjectOwn(noticesOf(services), project, true),
					},
				]
			: []),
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
			label: other ? t("Ignore") : hidden ? t("Show project") : t("Hide project"),
			pick: () => void setProjectHidden(noticesOf(services), project, !hidden),
		});
	}
	if (!other && keepsProjects(view)) {
		choices.push(gatedChoice(takeOut(services, project), lets));
	}
	const notify = projectNotify(view, id);
	if (notify) {
		choices.push(
			notifyChoice(
				notify,
				(level) =>
					void pickProjectNotify(services.source, id, notify.devices, level).then(
						(failure) => {
							if (failure !== null) showFailure(noticesOf(services), failure);
						}
					)
			)
		);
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
	hidden: boolean,
	lets: boolean,
	other = false
): void => {
	const choices = projectMenu(services, navigation, project, hidden, lets, other);
	showSheet({
		title: project.name,
		sections: [{ choices }],
		...(choices.some((choice) => choice.disabled) ? { footer: switchLine() } : {}),
	});
};

/**
 * Takes the project out of yours, or, unless this phone may (`lets`), says
 * in the sheet where to turn its switch on.
 */
export const takeProjectOut = (services: Services, project: Project, lets: boolean): void => {
	const choice = takeOut(services, project);
	if (lets) choice.pick();
	else showSheet(gatedPage(project.name, choice, lets));
};

/** Opens the hidden projects, each with a way to show it again. */
export const openHiddenProjects = (services: Services, projects: readonly Project[]): void =>
	choose(
		t("Hidden projects"),
		projects.map((project) => ({
			label: t("Show project {{name}}", { name: project.name }),
			pick: () =>
				void showProject(noticesOf(services), services.view.getState().view, project),
		}))
	);
