// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which projects the agent list shows: hiding one or showing it again, and
// making one yours or taking it out. A hidden project's group shows only
// while one of its agents calls it back, and the Hidden projects entry
// lists each one with a way to show it again. One that isn't yours is under
// Other places. What goes wrong shows in the list's notice, on every client.

import { t } from "../i18n";

import type { Project, ProjectId, Timestamp } from "../bindings";
import { failureOf } from "../data/failure";
import { sentence } from "../status/format";
import { addedBy, ownProjects } from "../view/own-projects";
import type { ViewState } from "../view/replica";
import { actorName } from "../view/select";

import { type InboxNotices, showFailure } from "./inbox-notice";

/** What the notice says when hiding or showing `project` didn't go through. */
export const hideFailure = (project: Project, hidden: boolean, failure: string): string => {
	const tried = t("Couldn't {{value1}} {{name}}", {
		value1: hidden ? "hide" : "show",
		name: project.name,
	});
	return `${tried}. ${sentence(failure)}.`;
};

/** Hides the project on every device, or shows it again, saying what went wrong. */
export const setProjectHidden = async (
	notices: InboxNotices,
	project: Project,
	hidden: boolean
): Promise<void> => {
	const failure = failureOf(await notices.source.setProjectHidden(project.id, hidden));
	if (failure !== null) showFailure(notices, hideFailure(project, hidden, failure));
};

/** Makes the project yours on every device, or takes it out, saying what went wrong. */
export const setProjectOwn = async (
	notices: InboxNotices,
	project: Project,
	own: boolean
): Promise<void> => {
	const failure = failureOf(await notices.source.setProjectOwn(project.id, own));
	if (failure === null) return;
	const { name } = project;
	const tried = own
		? t("Couldn't add {{name}}", { name })
		: t("Couldn't take {{name}} out", { name });
	showFailure(notices, `${tried}. ${sentence(failure)}.`);
};

/** Shows a hidden project again. One that isn't yours becomes so, or it would still not show. */
export const showProject = (
	notices: InboxNotices,
	view: ViewState,
	project: Project
): Promise<void> =>
	ownProjects(view).has(project.id)
		? setProjectHidden(notices, project, false)
		: setProjectOwn(notices, project, true);

/** What a project's group says while it's news that something added it for you. */
export const addedLine = (view: ViewState, project: ProjectId, now: Timestamp): string | null => {
	const by = addedBy(view, project, now);
	return by && t("Added by {{name}}", { name: actorName(view, by) });
};
