// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The names of the controls a tour can light up. Each app puts a name on
// the control itself, so a step finds it wherever a redesign moves it, and
// a test in the app goes through every tour and fails once one is gone.

export const TOUR_MARKS = [
	/** The list of agent CLIs on the first screen, with Install and Sign in. */
	"agent-setup",
	/** New agent, in the sidebar. */
	"new-agent",
	/** The form's first message with its buttons under it. */
	"start-agent",
	/** Start agent itself. */
	"start",
	/** The card of a prompt that waits for your answer. */
	"answer",
	/** The agents that wait on you, in the sidebar. */
	"needs-you",
	/** The box that asks the dispatcher, with what drops from it. */
	"dispatcher",
	/** The dispatcher's plan that waits for your yes. */
	"plan",
	/** Confirm, under that plan. */
	"confirm",
	/** The changed files in an agent's header. */
	"changes",
	/** The view with an agent's changes. */
	"changes-pane",
	/** Commit, over the changes. */
	"commit",
	/** The form a commit's message is written in. */
	"commit-form",
	/** The model an agent runs, under its message box. */
	"model",
	/** The open list of models. */
	"model-menu",
	/** Add device, under the devices. */
	"add-device",
	/** The Add device form. */
	"add-device-form",
	/** Where a phone's pairing starts. */
	"pair-phone",
	/** The code a phone scans. */
	"pair-code",
	/** New task, over the scheduled tasks. */
	"new-task",
	/** The form of a scheduled task. */
	"task-form",
] as const;

export type TourMark = (typeof TOUR_MARKS)[number];
