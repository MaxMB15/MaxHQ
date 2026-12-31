// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files the editor opens in the sample data and in tests, held in memory
// and answered as a device answers them, so everything the editor does works
// with no `maxd`: it reads, writes, renames, deletes and searches them, and
// a watch hears each change. The files are the checkout the sample Changes
// show, with one of each kind that opens in its own way: a long one, one
// with Windows line endings, one that holds a secret, a binary one, a link,
// ignored folders and a folder with thousands of files. In the browser an
// agent adds a line to `src/usage/meter.rs` every few seconds while it's
// open. What you change lasts until the app reloads.

import {
	type AgentId,
	type ChangedOnDisk,
	type FileEncoding,
	type FileEntry,
	type FileFacts,
	type FileMark,
	type FilesAnswer,
	type FilesAsk,
	type FilesAt,
	type FilesWhy,
	type FolderFiles,
	type FoundFile,
	type LineEdit,
	type LineEndings,
	MAX_FILE_PART,
	MAX_FOLDER_ENTRIES,
	type Timestamp,
	WATCH_WAIT_SECS,
} from "../bindings";
import type { FileCalls } from "../editor/files";
import { applyEdits, linesOf } from "../editor/lines";
import { folderOf, foldersAround, isUnder } from "../editor/paths";
import { fnv1a } from "../lib/fnv";
import { UNTRUSTED, UNTRUSTED_AGENT } from "./mock-changes";
import type { Result } from "./request-source";

/** The file calls of a `maxd` from before the editor. */
export const noEditor: FileCalls = { files: async () => ({ status: "ok", data: null }) };

/** The file a sample agent writes in while it's open. */
export const LIVE_FILE = "src/usage/meter.rs";
/** A file of several parts. */
export const LONG_FILE = "logs/poll-history.log";

type MockFile = {
	readonly text: string;
	readonly changedAt: Timestamp;
	readonly endings?: LineEndings;
	readonly encoding?: FileEncoding;
	readonly binary?: boolean;
	readonly readOnly?: boolean;
	/** Where it is for a link to one. */
	readonly to?: string;
};

const IGNORED = ["node_modules", "target", "logs"];
const SECRET = /(^|\/)(\.env(?!\.example)|.*\.pem$)/;

const METER = `//! The usage meter in the header.

use crate::cache::Cache;

pub fn draw(cache: &mut Cache, login: &Login) {
    // A redraw uses the kept answer, and only the poll asks.
    let usage = cache.get(login).unwrap_or_else(|| poll::ask(login));
    paint(usage);
}
`;

const CACHE_BEFORE = `//! What each login's last poll said.

use std::collections::HashMap;

#[derive(Default)]
pub struct Cache {
    entries: HashMap<Login, Entry>,
}

struct Entry {
    usage: Usage,
}

impl Cache {
    /// The answer for \`login\`, from the last poll when it's fresh.
    pub fn get(&mut self, login: &Login) -> Option<Usage> {
        let entry = self.entries.get(login)?;
        Some(entry.usage.clone())
    }

    pub fn put(&mut self, login: Login, usage: Usage) {
        self.entries.insert(login, Entry { usage });
    }
}
`;

const CACHE = CACHE_BEFORE.replace(
	"use std::collections::HashMap;\n",
	`use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How long an answer counts as fresh.
const FRESH_FOR: Duration = Duration::from_secs(30);
`
)
	.replace("    usage: Usage,\n}", "    usage: Usage,\n    at: Instant,\n}")
	.replace(
		"        Some(entry",
		`        if entry.at.elapsed() > FRESH_FOR {
            self.entries.remove(login);
            return None;
        }
        Some(entry`
	)
	.replace(
		"        self.entries.insert(login, Entry { usage });",
		`        let at = Instant::now();
        self.entries.insert(login, Entry { usage, at });`
	);

const COMMITTED: Readonly<Record<string, string>> = {
	".gitignore": `${IGNORED.map((name) => `/${name}/`).join("\n")}\n.env\n`,
	"Cargo.toml": `[package]\nname = "example-app"\nversion = "0.4.0"\nedition = "2024"\n\n[dependencies]\nserde = { version = "1", features = ["derive"] }\n`,
	"README.md": `# Example app\n\nShows how much of each login's limit is left.\n\n- \`cargo run\` starts it\n- \`cargo test\` runs the tests\n`,
	"RELEASING.md": `# Releasing\n\n1. Raise the version in \`Cargo.toml\`.\n2. Tag it.\n`,
	"docs/setup.md": `# Setup\n\nCopy \`.env.example\` to \`.env\` and fill in the token.\n`,
	"docs/meter.md": `# Usage\n\nThe meter asks each login how much of its limit is left.\n`,
	".env.example": `API_TOKEN=\n`,
	"src/main.rs": `mod cache;\nmod usage;\n\nfn main() {\n    usage::run(cache::Cache::default());\n}\n`,
	"src/cache.rs": CACHE_BEFORE,
	"src/usage/meter.rs": METER,
	"src/usage/poll.rs": `//! Asks each login on a timer.\n\npub fn ask(login: &Login) -> Usage {\n    login.client().usage()\n}\n`,
	"src/usage/legacy.rs": `//! The old poll, which asked on every redraw.\npub fn poll() -> Usage {\n    ask()\n}\n`,
	"scripts/setup.ps1": `# Sets up a Windows machine.\n$ErrorActionPreference = "Stop"\ncargo --version\nWrite-Host "Ready"\n`,
	"certs/dev.pem": `-----BEGIN EXAMPLE-----\nFRESH\n-----END EXAMPLE-----\n`,
	"assets/icons/names.json": `{\n\t"meter": "gauge",\n\t"cache": "layers"\n}\n`,
};

const longLog = (): string =>
	Array.from(
		{ length: 24_000 },
		(_, i) =>
			`2026-11-07T${String(Math.floor(i / 3600) % 24).padStart(2, "0")}:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z poll ${i} answered in ${(i * 37) % 900} ms`
	).join("\n") + "\n";

const seedFiles = (now: Timestamp): Map<string, MockFile> => {
	const files = new Map<string, MockFile>();
	const put = (path: string, text: string, more: Partial<MockFile> = {}) =>
		files.set(path, { text, changedAt: now - 60_000, ...more });
	for (const [path, text] of Object.entries(COMMITTED)) put(path, text);
	files.delete("src/usage/legacy.rs");
	files.delete("docs/meter.md");
	put("docs/usage.md", `${COMMITTED["docs/meter.md"]}It keeps the answer for 30 seconds.\n`);
	put("src/cache.rs", CACHE);
	put("scripts/setup.ps1", COMMITTED["scripts/setup.ps1"]!, { endings: "crlf" });
	put(
		"tests/cache.rs",
		`#[test]\nfn an_old_answer_is_asked_again() {\n    let mut cache = Cache::default();\n    cache.put(login(), usage());\n    assert!(cache.get(&login()).is_some());\n}\n`
	);
	put("assets/meter.png", "\0PNG", { binary: true });
	put(".env", "API_TOKEN=example-token\n");
	put("CHANGELOG.md", "", { to: "docs/usage.md" });
	put("target/debug/example-app", "\0ELF", { binary: true });
	put("node_modules/left-pad/index.js", "module.exports = (s, n) => String(s).padStart(n);\n", {
		readOnly: true,
	});
	put(LONG_FILE, longLog());
	for (let i = 1; i <= MAX_FOLDER_ENTRIES + 200; i += 1)
		put(`tests/fixtures/answers/answer-${i}.json`, `{ "used": ${i % 101} }\n`);
	return files;
};

const versionOf = (file: MockFile): string =>
	`${fnv1a(file.text)}-${file.text.length}${file.binary ? "b" : ""}`;

const byName = (a: string, b: string) =>
	a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Only what the sample needs of a pattern: a name, `*` and `**`.
const matcher = (patterns: readonly string[]) => {
	const all = patterns.map((one) => {
		const body = escaped(one.trim())
			.replace(/\\\*\\\*\/?/g, ".*")
			.replace(/\\\*/g, "[^/]*");
		return new RegExp(one.includes("/") ? `^${body}(/|$)` : `(^|/)${body}(/|$)`, "i");
	});
	return (path: string) => all.some((one) => one.test(path));
};

class Refusal extends Error {
	constructor(
		readonly why: FilesWhy,
		reason: string
	) {
		super(reason);
	}
}

/** The files of one sample checkout. */
const checkout = (now: () => Timestamp, untrusted: boolean) => {
	const files = seedFiles(now());
	const folders = new Set([...files.keys()].flatMap(foldersAround));
	const trash = new Map<string, Map<string, MockFile>>();
	let top = "/Users/me/code/example-app";
	const writers = new Map<string, AgentId>();
	const waiting = new Map<string, { readonly look: () => void; readonly end: () => void }>();

	const told = () => {
		for (const one of [...waiting.values()]) one.look();
	};
	const checked = (path: string): string => {
		const bad =
			path.startsWith("/") || path.split("/").some((one) => one === ".." || one === ".git");
		if (bad) throw new Refusal("outside", "That path isn't in this folder.");
		return path;
	};
	const real = (path: string): string => files.get(checked(path))?.to ?? path;
	const there = (path: string): MockFile => {
		const file = files.get(path);
		if (file) return file;
		if (folders.has(path)) throw new Refusal("not_a_file", `${path} is a folder.`);
		throw new Refusal("missing", `${path} isn't there.`);
	};
	const put = (path: string, file: MockFile, by?: AgentId) => {
		files.set(path, file);
		for (const folder of foldersAround(path)) folders.add(folder);
		if (by) writers.set(path, by);
		else writers.delete(path);
		told();
	};
	const facts = (path: string, file: MockFile): FileFacts => ({
		path,
		version: versionOf(file),
		bytes: file.text.length,
		changed_at: file.changedAt,
		lines: linesOf(file.text).length,
		encoding: file.encoding ?? "utf8",
		endings: file.endings ?? "lf",
		read_only: file.readOnly === true,
		secret: SECRET.test(path),
	});
	const ignored = (path: string) =>
		path === ".env" || IGNORED.some((folder) => isUnder(path, folder));

	const entriesOf = (folder: string): FileEntry[] => {
		const seen = new Map<string, FileEntry>();
		const add = (path: string, kind: FileEntry["kind"], link = false) => {
			const name = path.slice(folder === "" ? 0 : folder.length + 1);
			seen.set(name, {
				name,
				kind,
				...(link ? { link } : {}),
				...(ignored(path) ? { ignored: true } : {}),
				...(SECRET.test(path) ? { secret: true } : {}),
			});
		};
		for (const path of folders)
			if (folderOf(path) === folder && path !== "") add(path, "folder");
		for (const [path, file] of files)
			if (folderOf(path) === folder) add(path, "file", file.to !== undefined);
		return [...seen.values()].sort(
			(a, b) =>
				Number(b.kind === "folder") - Number(a.kind === "folder") || byName(a.name, b.name)
		);
	};
	const list = (path: string): FolderFiles => {
		checked(path);
		const none = { path, entries: [], truncated: false, stamp: "" };
		if (files.has(path)) return { ...none, refused: "not_a_file" };
		if (path !== "" && !folders.has(path)) return { ...none, refused: "missing" };
		const entries = entriesOf(path);
		return {
			path,
			entries: entries.slice(0, MAX_FOLDER_ENTRIES),
			truncated: entries.length > MAX_FOLDER_ENTRIES,
			stamp: String(fnv1a(JSON.stringify(entries))),
			refused: null,
		};
	};

	const marks = (): FileMark[] => {
		const out: FileMark[] = [];
		const paths = new Set([...files.keys(), ...Object.keys(COMMITTED)]);
		for (const path of [...paths].filter((one) => !ignored(one)).sort()) {
			const file = files.get(path);
			const before = COMMITTED[path];
			if (!file) {
				if (path !== "docs/meter.md") out.push({ path, mark: "deleted" });
			} else if (before === undefined) {
				// The rest of the folder is part of the last commit.
				if (!path.startsWith("tests/fixtures/") && !file.to)
					out.push({ path, mark: path === "docs/usage.md" ? "renamed" : "untracked" });
			} else if (file.text !== before) out.push({ path, mark: "modified" });
		}
		return out;
	};
	const marksStamp = () => String(fnv1a(JSON.stringify(marks())));

	const search = (ask: Extract<FilesAsk, { kind: "search" }>): FilesAnswer => {
		const { text, regex, case: exact, word, include, exclude } = ask.query;
		if (text === "")
			return { kind: "found", files: [], done: true, truncated: false, secrets: 0 };
		let find: RegExp;
		try {
			const body = regex ? text : escaped(text);
			find = new RegExp(word ? `\\b(?:${body})\\b` : body, exact ? "g" : "gi");
		} catch {
			throw new Refusal("invalid", "That pattern doesn't read as a regular expression.");
		}
		const wanted = matcher(include);
		const left = matcher(exclude);
		const found: FoundFile[] = [];
		let secrets = 0;
		for (const [path, file] of files) {
			if (file.binary || file.to || (!ask.query.ignored && ignored(path))) continue;
			if ((include.length > 0 && !wanted(path)) || left(path)) continue;
			if (SECRET.test(path)) {
				secrets += 1;
				continue;
			}
			const lines = linesOf(file.text).flatMap((line, i) => {
				const spans = [...line.matchAll(find)]
					.filter(([match]) => match !== "")
					.map((match) => ({ from: match.index, to: match.index + match[0].length }));
				return spans.length > 0 ? [{ line: i + 1, text: line, before: 0, spans }] : [];
			});
			if (lines.length > 0) found.push({ path, lines: lines.slice(0, 200) });
			if (found.length >= 500) break;
		}
		return { kind: "found", files: found, done: true, truncated: found.length >= 500, secrets };
	};

	// What differs from what the client has, or null when nothing does.
	const differs = (ask: Extract<FilesAsk, { kind: "watch" }>): FilesAnswer | null => {
		const listed = ask.folders.filter(
			({ path, stamp }) => (list(path).stamp || null) !== stamp
		);
		const changed = ask.files.flatMap(({ path, version }): ChangedOnDisk[] => {
			const file = files.get(real(path));
			const at = file ? versionOf(file) : null;
			return at === version ? [] : [{ path, version: at, by: writers.get(path) ?? null }];
		});
		const moved = ask.marks !== null && ask.marks !== marksStamp();
		return listed.length > 0 || changed.length > 0 || moved
			? {
					kind: "changed",
					folders: listed.map((one) => one.path),
					files: changed,
					marks: moved,
				}
			: null;
	};
	const NOTHING: FilesAnswer = { kind: "changed", folders: [], files: [], marks: false };
	const watch = (ask: Extract<FilesAsk, { kind: "watch" }>): Promise<FilesAnswer> =>
		new Promise((resolve) => {
			const end = (answer: FilesAnswer) => {
				clearTimeout(timer);
				if (waiting.get(ask.watch) === one) waiting.delete(ask.watch);
				resolve(answer);
			};
			const one = {
				look: () => {
					const answer = differs(ask);
					if (answer) end(answer);
				},
				end: () => end(NOTHING),
			};
			const timer = setTimeout(one.end, WATCH_WAIT_SECS * 1000);
			// A newer ask of the same watch takes the older one's place.
			waiting.get(ask.watch)?.end();
			waiting.set(ask.watch, one);
			if (ask.folders.length === 0 && ask.files.length === 0) one.end();
			else one.look();
		});

	const read = (ask: Extract<FilesAsk, { kind: "read" }>): FilesAnswer => {
		const path = real(ask.path);
		const before = COMMITTED[path];
		if (ask.side === "committed" && before === undefined)
			throw new Refusal("missing", `${path} isn't in the last commit.`);
		const file = ask.side === "committed" ? { text: before!, changedAt: now() } : there(path);
		const about = facts(path, file);
		if (about.secret && !ask.secret)
			throw new Refusal("secret", `${path} looks like it holds a secret.`);
		if (file.binary) throw new Refusal("binary", `${path} isn't text.`);
		if (ask.version !== null && ask.version !== about.version)
			throw new Refusal("changed", `${path} changed while it was read.`);
		const end = ask.from + MAX_FILE_PART;
		return {
			kind: "read",
			part: {
				facts: about,
				text: file.text.slice(ask.from, end),
				next: end < file.text.length ? end : null,
				total: file.text.length,
			},
		};
	};
	const write = (path: string, base: string | null, edits: readonly LineEdit[], by?: AgentId) => {
		const at = real(path);
		if (base === null) {
			if (files.has(at) || folders.has(at))
				throw new Refusal("exists", `${at} is there already.`);
			put(at, { text: applyEdits("", edits), changedAt: now() }, by);
		} else {
			const file = files.get(at);
			if (!file || versionOf(file) !== base)
				throw new Refusal("changed", `${at} changed on disk.`);
			if (file.readOnly) throw new Refusal("denied", `You may not write ${at}.`);
			put(at, { ...file, text: applyEdits(file.text, edits), changedAt: now() }, by);
		}
		return facts(at, files.get(at)!);
	};
	const move = (from: string, to: string) => {
		if (files.has(checked(to)) || folders.has(to))
			throw new Refusal("exists", `${to} is there already.`);
		if (!files.has(checked(from)) && !folders.has(from))
			throw new Refusal("missing", `${from} isn't there.`);
		for (const [path, file] of [...files]) {
			if (!isUnder(path, from)) continue;
			files.delete(path);
			files.set(to + path.slice(from.length), file);
		}
		for (const path of [...folders]) {
			if (!isUnder(path, from)) continue;
			folders.delete(path);
			folders.add(to + path.slice(from.length));
		}
		for (const folder of foldersAround(to)) folders.add(folder);
		told();
	};

	const answer = async (about: string | null, ask: FilesAsk): Promise<FilesAnswer> => {
		if (ask.kind !== "open" && about !== top)
			throw new Refusal("moved", "The files are in another folder now.");
		switch (ask.kind) {
			case "open":
				return {
					kind: "opened",
					root: {
						path: top,
						folder: "",
						git: true,
						ignores_case: true,
					},
				};
			case "list":
				return { kind: "listed", folders: ask.folders.map(list) };
			case "find": {
				const query = ask.query.toLowerCase();
				const fits = (path: string) => {
					let at = 0;
					for (const char of path.toLowerCase()) if (char === query[at]) at += 1;
					return at === query.length;
				};
				return {
					kind: "matches",
					matches: [...files.keys()]
						.filter((path) => !ignored(path) && fits(path))
						.sort((a, b) => a.length - b.length)
						.slice(0, 50)
						.map((path) => ({ path, kind: "file" as const })),
				};
			}
			case "read":
				return read(ask);
			case "write":
				return { kind: "written", facts: write(ask.path, ask.base, ask.edits) };
			case "make_folder":
				if (files.has(checked(ask.path)) || folders.has(ask.path))
					throw new Refusal("exists", `${ask.path} is there already.`);
				for (const folder of foldersAround(`${ask.path}/`)) folders.add(folder);
				told();
				return { kind: "done" };
			case "rename":
				move(ask.from, ask.to);
				return { kind: "done" };
			case "delete": {
				const gone = new Map<string, MockFile>();
				for (const top of ask.paths) {
					for (const [path, file] of [...files]) {
						if (!isUnder(path, checked(top))) continue;
						gone.set(path, file);
						files.delete(path);
					}
					for (const path of [...folders]) if (isUnder(path, top)) folders.delete(path);
				}
				trash.set(ask.undo, gone);
				told();
				return { kind: "done" };
			}
			case "undelete": {
				const gone = trash.get(ask.undo);
				if (!gone) throw new Refusal("missing", "That isn't kept anymore.");
				trash.delete(ask.undo);
				for (const [path, file] of gone) if (!files.has(path)) put(path, file);
				return { kind: "done" };
			}
			case "marks":
				if (untrusted && ask.trusted !== UNTRUSTED.token)
					return { kind: "needs_trust", ...UNTRUSTED };
				return { kind: "marks", marks: marks(), truncated: false, stamp: marksStamp() };
			case "watch":
				return watch(ask);
			case "search":
				return search(ask);
			case "stop_search":
				return { kind: "done" };
		}
	};
	return {
		/** A line an agent adds, as its edits land while you look. */
		agentWrites: (agent: AgentId | null) => {
			const file = files.get(LIVE_FILE);
			if (!file) return;
			const lines = linesOf(file.text);
			const n = lines.filter((line) => line.startsWith("// Checked")).length + 1;
			const at = lines.length - 1;
			put(
				LIVE_FILE,
				{
					...file,
					text: applyEdits(file.text, [
						{
							from: at,
							to: at,
							lines: [`// Checked ${n} ${n === 1 ? "time" : "times"}.`],
						},
					]),
					changedAt: now(),
				},
				agent ?? undefined
			);
		},
		watchesLive: (ask: FilesAsk) =>
			ask.kind === "watch" && ask.files.some((file) => file.path === LIVE_FILE),
		answer,
		/** Has the files be in another folder, with what's in them as it is. */
		moveTo: (path: string) => {
			top = path;
			for (const one of [...waiting.values()]) one.end();
		},
		/** Writes as an agent does, whatever is there. */
		writeAs: (agent: AgentId | null, path: string, text: string) =>
			put(path, { ...files.get(path), text, changedAt: now() }, agent ?? undefined),
	};
};

/** What the sample editor needs, and whether an agent writes while you look. */
export type MockEditorOptions = {
	readonly now?: () => Timestamp;
	readonly live?: boolean;
};

/** The sample files, with what tests do to them behind the editor's back. */
export type MockEditor = FileCalls & {
	/** Writes `text` to a file the way an agent at `at` does. */
	readonly writeAs: (at: FilesAt, agent: AgentId | null, path: string, text: string) => void;
	/** Moves the files at `at` to another folder, as when an agent goes to another worktree. */
	readonly moveTo: (at: FilesAt, path: string) => void;
};

/** How often the sample agent writes its line. */
const LIVE_EVERY_MS = 6_000;

/** The file calls over sample files. Each place has files of its own. */
export const mockEditor = ({
	now = Date.now,
	live = false,
}: MockEditorOptions = {}): MockEditor => {
	const places = new Map<string, ReturnType<typeof checkout>>();
	const wrote = new Map<string, number>();
	const placeOf = (at: FilesAt) => {
		const name = at.kind === "agent" ? at.agent : at.workspace;
		const held = places.get(name);
		if (held) return { name, place: held };
		const place = checkout(now, name === UNTRUSTED_AGENT);
		places.set(name, place);
		return { name, place };
	};
	return {
		files: async (at, top, ask): Promise<Result<FilesAnswer | null>> => {
			const { name, place } = placeOf(at);
			// The line comes once a while after the watch that would hear of it.
			const agent = at.kind === "agent" ? at.agent : null;
			const last = wrote.get(name) ?? 0;
			if (live && place.watchesLive(ask) && Date.now() - last > LIVE_EVERY_MS / 2) {
				wrote.set(name, Date.now());
				setTimeout(() => place.agentWrites(agent), LIVE_EVERY_MS);
			}
			try {
				return { status: "ok", data: await place.answer(top, ask) };
			} catch (error) {
				if (!(error instanceof Refusal)) throw error;
				return {
					status: "ok",
					data: { kind: "refused", why: error.why, reason: error.message },
				};
			}
		},
		moveTo: (at, path) => placeOf(at).place.moveTo(path),
		writeAs: (at, agent, path, text) => placeOf(at).place.writeAs(agent, path, text),
	};
};
