// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a model wrote, made ready for a field: without the fence, quotes or
// label some put around it, and without any line that credits a tool or a
// model, or signs for you. Models add those whatever they're told, and a
// commit goes out under your name.

/** A trailer that says who else had a hand in it, or signs for somebody. */
const TRAILER =
	/^\s*(?:co-?authored|signed-?off|generated|assisted|written|created|drafted|reviewed|acked|helped|suggested|made)-(?:by|with|using)\s*:|^\s*(?:claude|codex|cursor|copilot|chatgpt|gemini|ai)[\w -]{0,20}(?:session|agent|model|tool)?\s*:\s*(?:https?:|<)/i;

const TOOL =
	"(?:claude|codex|chatgpt|gpt|copilot|cursor|gemini|openai|anthropic|llama|qwen|mistral|(?:an? )?(?:ai|llm|bot|(?:language |coding )?model|(?:coding |ai )?(?:agent|assistant)))";
const MADE_BY = `(?:co-?)?(?:generated|written|created|authored|assisted|drafted|produced|made|built)(?: \\w+)? (?:by|with|using|via)(?: the)?(?: help (?:of|from))? \\W{0,3}${TOOL}\\b`;

/** A line that is a credit: it starts with one, whatever marks come before it. */
const CREDIT = new RegExp(
	`^[^\\p{L}\\p{N}]*(?:(?:this|the) (?:commit|change|message|text|description|pull request|merge request|pr|mr)(?: message| description)?(?: was| is| has been)? )?${MADE_BY}|^[^\\p{L}\\p{N}]*with (?:the )?help (?:of|from) ${TOOL}\\b`,
	"iu"
);
/** The same in brackets behind a line that says something. */
const ASIDE = new RegExp(`\\s*[([][^()\\[\\]]{0,20}${MADE_BY}[^()\\[\\]]{0,60}[)\\]]`, "giu");
const SESSION = /https?:\/\/(?:www\.)?claude\.(?:ai|com)\/(?:claude-)?code\b/i;
/** The robot some put in front of their credit. */
const ROBOT = /^\s*\u{1F916}/u;

/** How much of a line is looked at for a credit, which is never long. */
const MAX_LOOK = 300;

const isCredit = (line: string): boolean => {
	const start = line.slice(0, MAX_LOOK);
	return TRAILER.test(start) || CREDIT.test(start) || SESSION.test(start) || ROBOT.test(start);
};

/** An empty line, or a rule, which means nothing at the end of a text. */
const GAP = /^\s*(?:-{3,}|\*{3,}|_{3,})?\s*$/;

/** `text` with no credit to a tool or a model and no trailer that signs for you. */
export const withoutCredits = (text: string): string => {
	const lines = text
		.split("\n")
		.filter((line) => !isCredit(line))
		.map((line) => (line.length <= MAX_LOOK ? line.replace(ASIDE, "") : line));
	// What stood between the text and a credit goes with the credit.
	while (lines.length > 0 && GAP.test(lines.at(-1)!.slice(0, MAX_LOOK))) lines.pop();
	return lines
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
};

const THOUGHT = /^\s*<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/i;
const LABEL =
	/^\s*(?:\*\*)?(?:(?:the )?(?:git )?commit(?: message)?|message|subject|title|pull request(?: title)?)\s*:(?:\*\*)?\s*/i;

/** A model's answer as the text of a field, or "" when nothing is left of it. */
export const cleanDraft = (raw: string): string => {
	let text = raw.replace(/\r\n?/g, "\n").replaceAll("\0", "").replace(THOUGHT, "").trim();
	const fenced = /^(`{3,})[^\n]*\n([\s\S]*?)\n?\1\s*$/.exec(text);
	if (fenced) text = fenced[2]!.trim();
	text = text.replace(LABEL, "");
	if (!text.includes("\n")) text = text.replace(/^["“„«`](.*)["”“»`]$/u, "$1");
	return withoutCredits(text);
};

/** A pull request's title and text from one answer, whose first line is the title. */
export const pullTextOf = (text: string): { readonly title: string; readonly body: string } => {
	const [first = "", ...rest] = text.split("\n");
	const title = first
		.replace(/^#+\s+/, "")
		.replace(/^\*\*(.*)\*\*$/, "$1")
		.trim();
	const body = rest
		.join("\n")
		.trim()
		.replace(/^(?:\*\*)?(?:description|body)\s*:(?:\*\*)?\s*/i, "");
	return { title, body };
};
