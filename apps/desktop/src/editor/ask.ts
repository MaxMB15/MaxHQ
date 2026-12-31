// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Lines and files of the editor on their way to an agent: asking about them
// puts them in its message, and a comment waits with the others until you
// send them together. Text that may hold a secret asks first, since it goes
// to the agent's vendor.

import { openAgent } from "@/app/open-agent";
import type { Services } from "@/app/services";
import { commentsIn } from "@/changes/state";
import { requestConfirm } from "@/components/confirm";
import type { AgentId, FilesAt } from "@maxhq/shared/bindings";
import { fileLinesMarkdown, fileLinesTarget } from "@maxhq/shared/changes/comments";
import { inlineCode } from "@maxhq/shared/agent-view/tool-line";
import { nameOf } from "@maxhq/shared/folders/path";
import { t } from "@maxhq/shared/i18n";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";
import { noticesOf } from "@/sidebar/notices";

import type { CodeEditor } from "./code-host";
import { agentOf } from "./sessions";

/** The lines a selection touches. One that ends before a line's first character leaves it out. */
export const pickedLines = (
	code: CodeEditor
): { readonly first: number; readonly lines: string[] } | null => {
	const model = code.getModel();
	const picked = code.getSelection();
	if (!model || !picked) return null;
	const { startLineNumber: first, endLineNumber, endColumn } = picked;
	const last = endLineNumber > first && endColumn === 1 ? endLineNumber - 1 : endLineNumber;
	const lines = Array.from({ length: last - first + 1 }, (_, i) =>
		model.getLineContent(first + i)
	);
	return { first, lines };
};

const agentFor = (services: Services, at: FilesAt): AgentId | null => {
	const agent = agentOf(services, at);
	if (agent === null)
		showFailure(
			noticesOf(services),
			t("This agent is in a terminal, so it takes no messages here.")
		);
	return agent;
};

const maySend = async (services: Services, path: string, secret: boolean): Promise<boolean> =>
	!secret ||
	requestConfirm(services, {
		title: t("Put text from {{name}} in a message?", { name: nameOf(path) }),
		detail: t(
			"It looks like it holds a secret. What you send goes to the company behind the agent's model."
		),
		action: t("Put it in"),
	});

/** Puts the selected lines in the agent's message, for you to say what about them. */
export const askAboutLines = async (
	services: Services,
	at: FilesAt,
	path: string,
	code: CodeEditor,
	secret: boolean
): Promise<void> => {
	const picked = pickedLines(code);
	const agent = agentFor(services, at);
	if (!picked || agent === null || !(await maySend(services, path, secret))) return;
	quoteInbox.sendText(agent, fileLinesMarkdown(path, picked.first, picked.lines), true);
	openAgent(services, agent);
};

/** Puts a file's or a folder's path in the agent's message. */
export const askAboutPath = (services: Services, at: FilesAt, path: string): void => {
	const agent = agentFor(services, at);
	if (agent === null) return;
	quoteInbox.sendText(agent, `${inlineCode(path)} `, true);
	openAgent(services, agent);
};

/** Starts a comment on the selected lines, which waits with the agent's other comments. */
export const commentOnLines = async (
	services: Services,
	at: FilesAt,
	path: string,
	code: CodeEditor,
	secret: boolean
): Promise<void> => {
	const picked = pickedLines(code);
	const agent = agentFor(services, at);
	if (!picked || agent === null || !(await maySend(services, path, secret))) return;
	commentsIn(services).begin(agent, fileLinesTarget(path, picked.first, picked.lines));
};
