// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The PR reads and actions, shared by every screen that shows them: a
// project's list on each tab and its repo's branches, one PR, its files
// page by page, its conversation and its checks, what you do to one, and
// signing in to GitHub. A read the device refuses fails with the reason in
// words. Anything you do to a PR drops what was read of it and the lists, so
// they're read again.

import {
	type QueryClient,
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";

import { useEffect, useRef } from "react";

import { useServices, useSteadyView } from "@/app/services";
import type {
	DeviceId,
	MergeMethod,
	ProjectId,
	PullKey,
	PullListState,
	Timestamp,
} from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { keyHost } from "@maxhq/shared/forge/forges";
import {
	approvePull,
	commentOnPull,
	mergePull,
	type PullActed,
	type PullAt,
	rerunChecks,
	resolveThread,
	reviewPull,
	type ReviewSent,
	setAutoMerge,
} from "@maxhq/shared/pulls/act";
import { readOf } from "@maxhq/shared/pulls/read";
import { mergeWaitOf } from "@maxhq/shared/pulls/waits";
import { useGithubSignIn as useGithubSignInOn } from "@maxhq/shared/settings/github-sign-in";
import type { ViewState } from "@maxhq/shared/view/replica";

export { type GithubSignInState, SIGN_IN_CHECK_MS } from "@maxhq/shared/settings/github-sign-in";

const PULLS = "pulls";

/** What every query of one PR's reads starts with. Repositories compare in lower case. */
const pullKey = (key: PullKey) => [PULLS, "pull", keyHost(key), key.repo.toLowerCase(), key.number];

/** Drops what was read of a PR and every list, so they're read again. */
const dropPull = (queries: QueryClient, key: PullKey) =>
	Promise.all([
		queries.invalidateQueries({ queryKey: pullKey(key) }),
		queries.invalidateQueries({ queryKey: [PULLS, "list"] }),
	]);

/** A project's PRs on one tab, newest change first, read again every `everyMs` if given. */
export const usePulls = (
	project: ProjectId | undefined,
	state: PullListState,
	everyMs?: number
) => {
	const { source } = useServices();
	return useQuery({
		queryKey: [PULLS, "list", project, state],
		queryFn: async () => readOf(await source.listPulls(project!, state), "pulls").pulls,
		enabled: project !== undefined,
		refetchInterval: everyMs ?? false,
	});
};

/** A project's repository's branches and its default one, for the new-agent form. */
export const useBranches = (project: ProjectId | undefined) => {
	const { source } = useServices();
	return useQuery({
		queryKey: [PULLS, "branches", project],
		queryFn: async () => readOf(await source.listBranches(project!), "branches"),
		enabled: project !== undefined,
	});
};

/** Reads a PR again once the device that watches its merge says what became of it. */
export const useMergeWaitReads = (key: PullKey): void => {
	const queries = useQueryClient();
	const changed = mergeWaitOf(useSteadyView(), key)?.changed_at ?? null;
	const read = useRef(changed);
	useEffect(() => {
		if (read.current === changed) return;
		read.current = changed;
		void dropPull(queries, key);
	}, [queries, key, changed]);
};

// How often an open PR that shows is read again, so Merge knows of a check
// that failed or a review that came in since.
const OPEN_EVERY_MS = 60_000;

/** One PR in full, read on `device`, and again while it's open and shows. */
export const usePull = (device: DeviceId | undefined, key: PullKey | undefined) => {
	const { source } = useServices();
	return useQuery({
		queryKey: key ? [...pullKey(key), "detail", device] : [PULLS, "none"],
		queryFn: async () =>
			readOf(await source.getPull(device!, key!.repo, key!.number, key!.host), "pull").pull,
		enabled: device !== undefined && key !== undefined,
		refetchInterval: ({ state }) =>
			state.data?.summary.pull.state === "open" ? OPEN_EVERY_MS : false,
	});
};

/** A PR's changed files, a page at a time. `fetchNextPage` reads the next one. */
export const usePullFiles = (device: DeviceId | undefined, key: PullKey | undefined) => {
	const { source } = useServices();
	return useInfiniteQuery({
		queryKey: key ? [...pullKey(key), "files", device] : [PULLS, "none"],
		queryFn: async ({ pageParam }) =>
			readOf(
				await source.pullFiles(device!, key!.repo, key!.number, pageParam, key!.host),
				"pull_files"
			),
		initialPageParam: 1,
		getNextPageParam: (last, pages) => (last.more ? pages.length + 1 : undefined),
		enabled: device !== undefined && key !== undefined,
	});
};

/** A PR's conversation, oldest first. */
export const usePullComments = (device: DeviceId | undefined, key: PullKey | undefined) => {
	const { source } = useServices();
	return useQuery({
		queryKey: key ? [...pullKey(key), "comments", device] : [PULLS, "none"],
		queryFn: async () =>
			readOf(
				await source.pullComments(device!, key!.repo, key!.number, key!.host),
				"pull_comments"
			).comments,
		enabled: device !== undefined && key !== undefined,
	});
};

/** A PR's checks on its head, and how they stand together. */
export const usePullChecks = (device: DeviceId | undefined, key: PullKey | undefined) => {
	const { source } = useServices();
	return useQuery({
		queryKey: key ? [...pullKey(key), "checks", device] : [PULLS, "none"],
		queryFn: async () => {
			const { state, checks } = readOf(
				await source.pullChecks(device!, key!.repo, key!.number, key!.host),
				"pull_checks"
			);
			return { state, checks };
		},
		enabled: device !== undefined && key !== undefined,
	});
};

/**
 * Does something to a PR as you, then drops what was read of it, so it's
 * read again, and once more after `againMs` for something the forge takes a
 * moment to show. The result says done or why not.
 */
const useActOnPull = <Asked extends { readonly pull: PullAt }>(
	act: (source: DataSource, view: ViewState, now: Timestamp, asked: Asked) => Promise<PullActed>,
	againMs?: number
) => {
	const { source, view } = useServices();
	const queries = useQueryClient();
	return useMutation({
		mutationFn: (asked: Asked) => act(source, view.getState().view, Date.now(), asked),
		onSettled: (_acted, _error, { pull }) => {
			if (againMs !== undefined) setTimeout(() => void dropPull(queries, pull.key), againMs);
			return dropPull(queries, pull.key);
		},
	});
};

/** Merges a PR at the head the viewer showed. */
export const useMergePull = () =>
	useActOnPull<{ pull: PullAt; method: MergeMethod }>((source, view, now, asked) =>
		mergePull(source, view, now, asked.pull, asked.method)
	);

/** Approves a PR's head. */
export const useApprovePull = () =>
	useActOnPull<{ pull: PullAt }>((source, view, now, asked) =>
		approvePull(source, view, now, asked.pull)
	);

/** Runs a PR's failed checks again, one by its rerun's ID or all of them with null. */
export const useRerunChecks = () =>
	useActOnPull<{ pull: PullAt; check: string | null }>(
		(source, view, now, asked) => rerunChecks(source, view, now, asked.pull, asked.check),
		6_000
	);

/** Has a PR's forge merge it by itself once its checks pass, or stops that with null. */
export const useAutoMerge = () =>
	useActOnPull<{ pull: PullAt; method: MergeMethod | null }>((source, view, now, asked) =>
		setAutoMerge(source, view, now, asked.pull, asked.method)
	);

/** Comments on a PR, in a thread or in its conversation with null. */
export const useCommentOnPull = () =>
	useActOnPull<{ pull: PullAt; thread: string | null; body: string }>(
		(source, view, now, asked) =>
			commentOnPull(source, view, now, asked.pull, asked.thread, asked.body)
	);

/** Marks a thread resolved, or opens it again. */
export const useResolveThread = () =>
	useActOnPull<{ pull: PullAt; thread: string; resolved: boolean }>((source, view, now, asked) =>
		resolveThread(source, view, now, asked.pull, asked.thread, asked.resolved)
	);

/** Sends a review of a PR's head. */
export const useReviewPull = () =>
	useActOnPull<{ pull: PullAt } & ReviewSent>((source, view, now, { pull, ...review }) =>
		reviewPull(source, view, now, pull, review)
	);

/**
 * Signs you in to GitHub on a device you pick. `begin` asks it for a code
 * to enter on GitHub, and the sign-in is done once that device's
 * `github_user` login shows up on the state stream. The phone runs the
 * same, so it lives in the shared package.
 */
export const useGithubSignIn = () => {
	const { source } = useServices();
	const view = useSteadyView();
	return useGithubSignInOn(source, view);
};
