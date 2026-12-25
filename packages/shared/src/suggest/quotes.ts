// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Takes out of an agent's words the ones it quotes: text between quotation
// marks, and code with a space in it, such as a line of a page or a log. A
// suggested reply speaks for you, so it may repeat what the agent asks and
// never what someone else wrote. It reads the text once from start to end,
// so a long line costs no more than its length.

/** What stands where a quote was. */
export const LEFT_OUT = "…";

/** Code longer than this isn't the name of something. */
const NAME_CHARS = 60;

/** Each opening mark that always opens, and the marks that may close it. */
const CLOSERS: Readonly<Record<string, string>> = {
	"“": "”",
	"„": "“”",
	"‚": "‘’",
	"«": "»",
	"‹": "›",
	"「": "」",
	"『": "』",
};

/** Marks that only close, so one with no opening ends a quote from before. */
const ONLY_CLOSE = "”»›」』";

/** Quotation marks written as HTML, which show as marks. */
const AS_HTML =
	/&(?:quot|apos|[lr](?:a|d|s|sa)quo|bdquo|sbquo|#0*(?:3[49]|171|187|82(?:1[6-9]|2[0-2]|49|50))|#x0*(?:2[27]|ab|bb|201[89a-e]|203[9a]));/giu;

const HTML_MARKS: Readonly<Record<string, string>> = {
	quot: '"',
	apos: "'",
	lsquo: "‘",
	rsquo: "’",
	sbquo: "‚",
	lsaquo: "‹",
	rsaquo: "›",
	laquo: "«",
	raquo: "»",
	bdquo: "„",
	ldquo: "“",
	rdquo: "”",
};

/** The mark an entity such as `&quot;`, `&#34;` or `&#x22;` shows. */
const markOf = (entity: string): string => {
	const name = entity.slice(1, -1).toLowerCase();
	if (!name.startsWith("#")) return HTML_MARKS[name] ?? '"';
	return String.fromCodePoint(
		name.startsWith("#x") ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
	);
};

const isWord = (char: string | undefined): boolean =>
	char !== undefined && /[\p{L}\p{N}]/u.test(char);

const isSpace = (char: string | undefined): boolean => char === undefined || /\s/u.test(char);

/** `text` with {@link LEFT_OUT} for each quote and each piece of code that isn't a name. */
export const withoutQuotes = (source: string): string => {
	const text = source.replace(AS_HTML, markOf);
	/** What has no closing mark in the rest of the text, so it's looked for once. */
	const unclosed = new Set<string>();
	let out = "";
	let at = 0;

	/** The place of the mark that closes `mark`, opened at `at`, or -1. */
	const closing = (mark: string): number => {
		if (unclosed.has(mark)) return -1;
		const single = mark === "'" || mark === "‘";
		// German may turn the angled marks around, as in »so«.
		const closers = single ? "'’" : mark === "»" ? "«" : (CLOSERS[mark] ?? mark);
		let depth = 1;
		for (let end = at + 1; end < text.length; end += 1) {
			const char = text[end]!;
			if (closers.includes(char)) {
				// An apostrophe has a letter after it, as in `don't`.
				if (single && (isWord(text[end + 1]) || isSpace(text[end - 1]))) continue;
				depth -= 1;
				if (depth === 0) return end;
			} else if (char === mark && !single) depth += 1;
		}
		unclosed.add(mark);
		return -1;
	};

	while (at < text.length) {
		const char = text[at]!;
		if (char === "`") {
			let ticks = 1;
			while (text[at + ticks] === "`") ticks += 1;
			const fence = "`".repeat(ticks);
			let end = unclosed.has(fence) ? -1 : text.indexOf(fence, at + ticks);
			// Only as many ticks as opened it close it.
			while (end !== -1 && (text[end + ticks] === "`" || text[end - 1] === "`")) {
				let next = end + 1;
				while (text[next] === "`") next += 1;
				end = text.indexOf(fence, next);
			}
			if (end === -1) {
				unclosed.add(fence);
				at += ticks;
				continue;
			}
			const code = text.slice(at + ticks, end).trim();
			out +=
				/\s/u.test(code) || code.length > NAME_CHARS ? LEFT_OUT : `${fence}${code}${fence}`;
			at = end + ticks;
			continue;
		}
		// Markdown shows an escaped mark as the mark.
		if (char === "\\" && /["'“”„‚‘’«»‹›]/u.test(text[at + 1] ?? "")) {
			at += 1;
			continue;
		}
		const before = text[at - 1];
		const after = text[at + 1];
		const single = char === "'" || char === "‘";
		const opens =
			char in CLOSERS ||
			((char === '"' || single || (char === "»" && isWord(after))) &&
				!isWord(before) &&
				!isSpace(after));
		if (opens) {
			const end = closing(char);
			if (end !== -1) {
				out += LEFT_OUT;
				at = end + 1;
				continue;
			}
			// A quote that never ends takes the rest with it. A single mark is
			// more likely an apostrophe, as in `'24`.
			if (!single) return out + LEFT_OUT;
		} else if (ONLY_CLOSE.includes(char) || (char === '"' && !/\p{N}/u.test(before ?? ""))) {
			// It closes a quote from before this text. Inches have a number.
			out = LEFT_OUT;
			at += 1;
			continue;
		}
		out += char;
		at += 1;
	}
	return out;
};
