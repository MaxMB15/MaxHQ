// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which of the files replies name are there, as each agent's device says.
// Rows ask as they show, never while they draw: what they name in a moment
// goes as one request for each agent, and the answers are kept by agent and
// path, so a file named in ten replies is asked about once. An answer ages,
// since an agent writes the file it named a moment ago, so a row that shows
// later asks again, and every row that names the file then follows.

import { useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { type AgentId, CHECK_FILES_MOST } from "../bindings";
import type { DataSource } from "../data/source";
import { type CodeFiles, codeFilesIn, NO_FILES } from "./code-files";

type Checker = Pick<DataSource, "checkFiles">;

/** How long rows gather before they ask, in milliseconds. */
const GATHER = 100;

/** How long a file that's there isn't asked about again, in milliseconds. */
const THERE_FOR = 10 * 60_000;

/** How long one that isn't there is taken as gone, in milliseconds. */
const GONE_FOR = 5_000;

/** The most answers kept. The oldest go first. */
const KEPT = 5_000;

type Answer = { readonly there: boolean; readonly at: number };

const store = createStore<{ answers: ReadonlyMap<string, Answer> }>(() => ({
	answers: new Map(),
}));

const keyFor = (agent: AgentId, path: string) => `${agent}\n${path}`;

// What's waiting to be asked, by agent, and the keys on their way.
let gathered = new Map<AgentId, { source: Checker; paths: Set<string> }>();
let timer: ReturnType<typeof setTimeout> | null = null;
const asking = new Set<string>();

const ask = async (source: Checker, agent: AgentId, paths: readonly string[]) => {
	for (const path of paths) asking.add(keyFor(agent, path));
	// A device that's away or too old says nothing, so its files stay as
	// they were, and a row that shows later asks again.
	const there = await source.checkFiles(agent, paths).catch(() => null);
	const found = there && new Set(there);
	const at = Date.now();
	store.setState(({ answers }) => {
		const next = new Map(answers);
		for (const path of paths) {
			const key = keyFor(agent, path);
			const before = next.get(key)?.there ?? false;
			next.delete(key);
			next.set(key, { there: found ? found.has(path) : before, at });
		}
		for (const key of next.keys()) {
			if (next.size <= KEPT) break;
			next.delete(key);
		}
		return { answers: next };
	});
	for (const path of paths) asking.delete(keyFor(agent, path));
};

const send = () => {
	timer = null;
	const all = gathered;
	gathered = new Map();
	for (const [agent, { source, paths }] of all) {
		const list = [...paths];
		for (let at = 0; at < list.length; at += CHECK_FILES_MOST)
			void ask(source, agent, list.slice(at, at + CHECK_FILES_MOST));
	}
};

/** Asks the agent's device about `paths`, unless it just said or is being asked. */
export const askFiles = (source: Checker, agent: AgentId, paths: Iterable<string>) => {
	const now = Date.now();
	for (const path of paths) {
		const key = keyFor(agent, path);
		const answer = store.getState().answers.get(key);
		if (answer && now - answer.at < (answer.there ? THERE_FOR : GONE_FOR)) continue;
		if (asking.has(key)) continue;
		const waiting = gathered.get(agent) ?? { source, paths: new Set<string>() };
		waiting.paths.add(path);
		gathered.set(agent, waiting);
	}
	if (gathered.size > 0) timer ??= setTimeout(send, GATHER);
};

/** The code in `named` whose file is there as far as the agent's device has said, a line each. */
export const codesThere = (agent: AgentId, named: CodeFiles): string => {
	const { answers } = store.getState();
	return [...named]
		.filter(([, { path }]) => answers.get(keyFor(agent, path))?.there)
		.map(([code]) => code)
		.join("\n");
};

/** Forgets every answer, for tests. */
export const clearFileChecks = () => {
	if (timer !== null) clearTimeout(timer);
	timer = null;
	gathered = new Map();
	asking.clear();
	store.setState({ answers: new Map() });
};

/**
 * The files `text` names in inline code that are there on the agent's
 * device. None with no agent to ask, and none while `text` is null, as for
 * a message still streaming in.
 */
export const useCodeFiles = (
	source: Checker | null,
	agent: AgentId | null,
	text: string | null
): CodeFiles => {
	const named = useMemo(
		() => (source && agent && text ? codeFilesIn(text) : NO_FILES),
		[source, agent, text]
	);
	useEffect(() => {
		if (!source || !agent || named.size === 0) return;
		askFiles(source, agent, new Set([...named.values()].map(({ path }) => path)));
	}, [source, agent, named]);
	// As one string, so a row only draws again when its own files change.
	const there = useStore(store, () => (agent === null ? "" : codesThere(agent, named)));
	return useMemo(() => {
		if (there === "") return NO_FILES;
		const codes = new Set(there.split("\n"));
		return new Map([...named].filter(([code]) => codes.has(code)));
	}, [named, there]);
};
