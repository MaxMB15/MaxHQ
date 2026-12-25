// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the PR viewer puts in an agent's message: a check that failed, or
// a comment, each as one pill that reads as Markdown once it goes. The
// message is in English, as the ones a PR chip sends are.

import { inlineCode } from "../agent-view/tool-line";
import type { Agent, PullCheck, PullComment, PullKey } from "../bindings";
import { nameOf } from "../folders/path";
import { termsFor } from "../forge/terms";
import { formatNumber, t } from "../i18n";
import type { SnippetPill } from "../pills/draft";
import type { ViewState } from "../view/replica";
import { fixChecks, pullInWords } from "./chip";
import { agentsWithPull } from "./links";

/** The most characters of a comment a message quotes. Its link has the rest. */
const MAX_COMMENT = 4_000;

/** The agents linked to the PR that take messages. A session in a terminal doesn't. */
export const pullReaders = (view: ViewState, key: PullKey): Agent[] =>
	agentsWithPull(view, key).filter((agent) => agent.control !== "observed");

/** Checks that failed, for an agent to fix. */
export const checksSnippet = (key: PullKey, checks: readonly PullCheck[]): SnippetPill => {
	const pull = termsFor(key).mark(key.number);
	const [only] = checks.length === 1 ? checks : [];
	const listed = checks.map(({ name, url }) => `- ${inlineCode(name)}${url ? `: ${url}` : ""}`);
	return {
		type: "snippet",
		title: only
			? t("{{name}} failed on {{pull}}", { name: only.name, pull })
			: t("{{countText}} failed checks on {{pull}}", {
					count: checks.length,
					countText: formatNumber(checks.length),
					pull,
				}),
		text: `${fixChecks(key, only ? "this failing check" : "these failing checks")}\n\n${listed.join("\n")}`,
	};
};

/**
 * A comment's words as a quote, so they never read as yours. HTML comments
 * don't show in the viewer, so they stay out of what you send too.
 */
const quoted = (body: string): string => {
	const seen = body.replace(/<!--[\s\S]*?-->/g, "").trim();
	const cut = seen.length > MAX_COMMENT ? `${seen.slice(0, MAX_COMMENT).trimEnd()}…` : seen;
	return cut
		.split("\n")
		.map((line) => `> ${line}`.trimEnd())
		.join("\n");
};

/** A comment on the PR, for an agent to answer in the code. */
export const commentSnippet = (key: PullKey, comment: PullComment): SnippetPill => {
	const { author, path, line, url } = comment;
	const at =
		path === null ? "" : `, on ${inlineCode(path)}${line === null ? "" : `, line ${line}`}`;
	const where =
		path === null
			? termsFor(key).mark(key.number)
			: `${nameOf(path)}${line === null ? "" : `:${line}`}`;
	return {
		type: "snippet",
		title: t("{{author}} on {{where}}", { author, where }),
		text: `Look at this comment by ${author} on ${pullInWords(key)}${at}. Fix what it points out, or tell me why it needs no change. It's at ${url}\n\n${quoted(comment.body)}`,
	};
};
