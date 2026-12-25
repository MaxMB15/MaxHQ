// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One draft from start to end: it reads the diffs it needs, asks the model
// you picked and makes its answer fit for the field. A file that looks like
// it holds a secret, or whose diff does, gives its name and nothing else.

import type {
	AccountId,
	AgentId,
	ChangedFile,
	Changes,
	ChangesOf,
	DraftAsk,
	ModelTurn,
} from "../../bindings";
import { t } from "../../i18n";
import type { ModelRun } from "../../suggest/suggester";
import { baseName } from "../git-state";
import { draftOf, type GitWork } from "../git-work";
import { type AskChanges, type KeptTrust, PATCHES_AT_ONCE } from "../reader";
import { cleanDraft, pullTextOf } from "./clean";
import { byWeight } from "./gist";
import {
	type DraftFacts,
	type DraftKind,
	isExample,
	largePrompt,
	LARGE_ROOM,
	SMALL_ROOM,
	smallPrompt,
} from "./prompt";
import type { DraftField, DraftRun } from "./run";
import { inStyle } from "./style";
import type { DraftWriter } from "./writers";

/**
 * Runs this computer's own model over a conversation. `again` counts the
 * drafts before this one: told to write another, a small model writes the
 * same, so the client has it pick differently.
 */
export type RunDraft = (turns: readonly ModelTurn[], again: number) => ModelRun;

/** What a draft needs from its client. */
export type DraftHost = {
	readonly ask: AskChanges;
	readonly trust: KeptTrust;
	/** Has an account write. Null when its device is too old to. */
	readonly write: (account: AccountId, ask: DraftAsk) => Promise<string | null>;
	/** This computer's own model, where there's one. */
	readonly computer?: RunDraft;
};

/** What to write a draft of. */
export type DraftJob = {
	readonly kind: DraftKind;
	readonly writer: DraftWriter;
	/** The changes as the form has them. */
	readonly changes: Changes;
	/** The ticked files of a commit. A pull request reads its whole branch. */
	readonly picked: ReadonlySet<string>;
	/** The branch a pull request goes into, as its forge names it. */
	readonly base: string | null;
	/** A pull request's description as it stands, for a model that writes only a title. */
	readonly body: string;
	/** The agent's last finished reply, or null. */
	readonly said: string | null;
	/** The draft before this one, to write another. */
	readonly before: string | null;
	/** How many drafts came before it. */
	readonly again: number;
};

/** Text that is a key or a token, whatever its file is called. */
const SECRET =
	/-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk-[\w-]{20,}|gh[pousr]_\w{30,}|github_pat_\w{30,}|glpat-[\w-]{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35})/;

/** The least an agent has to have said for it to explain a change. */
const MIN_SAID = 40;

/** What to say when the small model has only a diff to go by, which it can't read well enough. */
const noWords = (): string =>
	t(
		"The agent hasn't said yet what it changed, and this Mac's model can't tell from the code alone. Write it yourself, or pick another writer."
	);

const patchesOf = async (
	{ ask, trust }: DraftHost,
	of: ChangesOf,
	files: readonly ChangedFile[]
): Promise<ReadonlyMap<string, string>> => {
	const paths = byWeight(files.filter((file) => !file.secret && !file.binary))
		.slice(0, PATCHES_AT_ONCE)
		.map(({ path, from }) => ({ path, from }));
	if (paths.length === 0) return new Map();
	const read = await ask({ of, part: { kind: "patches", paths }, trusted: trust.read() });
	if (read?.kind !== "patches") return new Map();
	return new Map(
		read.patches.flatMap(({ path, patch }) =>
			patch !== null && !SECRET.test(patch) ? [[path, patch] as const] : []
		)
	);
};

/**
 * What a pull request brings: the branch's files, and its commits, the
 * oldest first. A read of the branch also has what isn't committed, which
 * the request won't have, so a file with any of that stays out whole. Its
 * commits still name what they did to it.
 */
const branchOf = async (
	{ ask, trust }: DraftHost,
	of: ChangesOf
): Promise<{ changes: Changes; commits: string[] }> => {
	const files = (which: ChangesOf) =>
		ask({ of: which, part: { kind: "files" }, trusted: trust.read() });
	const [read, loose] = await Promise.all([files(of), files({ kind: "uncommitted" })]);
	if (read?.kind !== "files" || loose?.kind !== "files")
		throw new Error(t("Couldn't read what the branch changed."));
	const left = new Set(loose.changes.files.map(({ path }) => path));
	const changes = {
		...read.changes,
		files: read.changes.files.filter(({ path }) => !left.has(path)),
	};
	const all = changes.commits ?? [];
	const base = all.findIndex(({ id }) => id === changes.against);
	return {
		changes,
		commits: (base < 0 ? [] : all.slice(0, base)).map(({ title }) => title).reverse(),
	};
};

const factsOf = async (host: DraftHost, job: DraftJob): Promise<DraftFacts> => {
	const { kind, picked, base, before } = job;
	const said = (job.said?.trim().length ?? 0) >= MIN_SAID ? job.said : null;
	const from = job.changes.bases.find((one) => baseName(one) === base) ?? null;
	const of: ChangesOf =
		kind === "commit" ? { kind: "uncommitted" } : { kind: "branch", base: from };
	const branch = kind === "commit" ? null : await branchOf(host, of);
	const changes: Changes = branch?.changes ?? job.changes;
	const files = changes.files.filter((file) => branch !== null || picked.has(file.path));
	const patches = await patchesOf(host, of, files);
	return {
		files: files.map((file) => ({ ...file, patch: patches.get(file.path) ?? null })),
		branch: changes.branch,
		recent: (changes.commits ?? []).map(({ title }) => title),
		said,
		commits: branch?.commits ?? [],
		before,
	};
};

/** A pull request's text from its commits, for a model that writes only the title. */
const listed = (commits: readonly string[]): string =>
	commits.length < 2 ? "" : commits.map((title) => `- ${title}`).join("\n");

/** Writes a draft. The text is empty when nothing worth showing came of it. */
export const writeDraft = (host: DraftHost, job: DraftJob): DraftRun => {
	let stopped = false;
	let stopModel: (() => void) | null = null;

	const small = async (facts: DraftFacts, run: RunDraft): Promise<string> => {
		if (facts.said === null && facts.commits.length === 0) throw new Error(noWords());
		const model = run(smallPrompt(facts, SMALL_ROOM), job.again);
		stopModel = model.stop;
		const answer = cleanDraft((await model.answer) ?? "").split("\n")[0] ?? "";
		if (isExample(answer)) return "";
		const subject = inStyle(answer, facts);
		return job.kind === "pull" && subject !== ""
			? pullAsText({ title: subject, body: listed(facts.commits) || job.body })
			: subject;
	};
	const large = async (facts: DraftFacts, account: AccountId, model: string | null) => {
		const answer = await host.write(account, {
			...largePrompt(job.kind, facts, LARGE_ROOM),
			model,
		});
		if (answer === null)
			throw new Error(t("The account's device needs a newer maxd to write drafts."));
		const text = cleanDraft(answer);
		// As the form puts it together again, so undo knows its own draft.
		return job.kind === "pull" ? pullAsText(pullTextOf(text)) : text;
	};

	const text = (async () => {
		const facts = await factsOf(host, job);
		if (stopped) return "";
		const { writer } = job;
		if (writer.kind === "account") return large(facts, writer.account, writer.model);
		if (!host.computer) throw new Error(t("This computer has no model of its own."));
		return small(facts, host.computer);
	})();
	return {
		text,
		stop: () => {
			stopped = true;
			stopModel?.();
		},
	};
};

/** A pull request's title and text as one, which `pullTextOf` takes apart again. */
export const pullAsText = ({ title, body }: { readonly title: string; readonly body: string }) =>
	body === "" ? title : `${title}\n\n${body}`;

/** The commit message an agent's form holds, as the field its drafts go in. */
export const commitField = (work: GitWork, agent: AgentId): DraftField => ({
	read: () => draftOf(work.store.getState(), agent).message,
	write: (text) => work.setMessage(agent, text),
});

/**
 * The title and description an agent's form holds, as one field. The form
 * has to be in the store first, as it is once you typed in it.
 */
export const pullField = (work: GitWork, agent: AgentId): DraftField => {
	const held = () => draftOf(work.store.getState(), agent).pull;
	return {
		read: () => {
			const pull = held();
			return pull ? pullAsText(pull) : "";
		},
		write: (text) => {
			const pull = held();
			if (pull) work.setPull(agent, { ...pull, ...pullTextOf(text) });
		},
	};
};
