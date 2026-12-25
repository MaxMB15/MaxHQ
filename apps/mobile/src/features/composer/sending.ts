// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Sending a box's message while you may lock the phone or leave the app.
// The links stay and the app runs on until it went, for as long as the
// phone allows. One that didn't go stays in its box: a notification says
// so when the app is off the screen, and the app does when it opens.

import { t } from "@maxhq/shared/i18n";

import { AppState } from "react-native";

import type { Agent } from "@maxhq/shared/bindings";

import { whileLinked } from "../../platform/background";
import type { Cut } from "../../platform/links";
import { documentStorage } from "../../platform/storage";
import { showNote } from "../../push/note";
import { notifyError } from "../../ui/notice";
import { boxSending } from "./open-boxes";
import type { Sent } from "./send";
import { createUnsent } from "./unsent";

const unsent = createUnsent(documentStorage("unsent.json"));

const inFront = () => AppState.currentState === "active";

const tell = () => unsent.tell(boxSending, notifyError);

/** Says which messages didn't go, now and each time the app opens. Returns the way to stop. */
export const watchUnsent = (): (() => void) => {
	tell();
	const watch = AppState.addEventListener("change", (state) => {
		if (state === "active") tell();
	});
	return () => watch.remove();
};

/** Runs `send`, a step of sending a message to `agent`, with the links kept until it ends. */
export const whileSending = (agent: Agent, send: (cut: Cut) => Promise<Sent>): Promise<Sent> =>
	whileLinked(
		async (cut) => {
			const result = await send(cut).catch((error: unknown) => {
				unsent.settle(agent.id);
				throw error;
			});
			if (result.sent || result.failure === null || (inFront() && !cut.happened())) {
				unsent.settle(agent.id);
				return result;
			}
			unsent.cut(agent.id);
			if (!inFront()) {
				await showNote(
					{ agent: agent.id, attention: null, options: [] },
					t("Your message didn't go"),
					t("{{agent}}: open MaxHQ to send it.", { agent: agent.title })
				);
			}
			return result;
		},
		() => unsent.leave(agent.id, agent.title)
	);
