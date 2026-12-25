// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The viewer's Files and Checks tabs. Files come a page at a time, each with
// its diff, whose lines take comments for your review. Checks group as
// failing, pending, passing and skipped. A failing check runs again as you,
// and goes in the message of an agent linked to the PR.

import { t, useI18n, formatNumber } from "@maxhq/shared/i18n";

import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";

import { type DiffComments, DiffView } from "@/agent-view/diff-view";
import { useView } from "@/app/services";
import { cn } from "@/lib/utils";
import { SECONDARY, StatusNote } from "@/settings/controls";
import type { PullCheck, PullFile } from "@maxhq/shared/bindings";
import { termsFor } from "@maxhq/shared/forge/terms";
import { useNow } from "@maxhq/shared/lib/clock";
import { pullSignIn, reviewerAt } from "@maxhq/shared/pulls/devices";
import { CHECK_GROUPS, CHECK_STATE, checksLabel, FILE_STATUS } from "@maxhq/shared/pulls/look";
import { checksSnippet } from "@maxhq/shared/pulls/to-agent";
import { appSettingsUrl, appSlugOn } from "@maxhq/shared/settings/github-sign-in";
import type { ShownPull } from "@maxhq/shared/ui/store";

import { useActing } from "./acting";
import { FileLine } from "./file-line";
import { useFileNotes } from "./line-notes";
import { ChecksMark, OutLink, UnknownChecksBanner } from "./look";
import { AddToMessage, Quiet, SMALL, Status, useReaders, useShownPage } from "./parts";
import { usePull, usePullChecks, usePullFiles, useRerunChecks } from "./queries";

/**
 * GitHub's patch for a file with the file headers a diff view reads. GitHub
 * leaves them out, since the file is named beside the patch.
 */
export const withHeaders = (file: PullFile & { patch: string }): string => {
	const before = file.status === "added" ? "/dev/null" : `a/${file.path}`;
	const after = file.status === "removed" ? "/dev/null" : `b/${file.path}`;
	return `--- ${before}\n+++ ${after}\n${file.patch}`;
};

/** One changed file with its diff, or `noPatch` when there's none to show. */
export const FileRow = ({
	file,
	noPatch = t("GitHub shows no diff for this file."),
	comments,
}: {
	file: PullFile;
	noPatch?: string;
	/** Your comments on its lines, where it takes any. */
	comments?: DiffComments;
}) => {
	useI18n();
	return (
		<li className="flex flex-col gap-1.5">
			<div className="flex min-w-0 items-center gap-2 text-[12px]">
				<FileLine status={FILE_STATUS[file.status]} path={file.path} size={file} />
			</div>
			{file.patch ? (
				<div className="overflow-hidden rounded-[7px] border border-sidebar-border">
					<DiffView
						patch={withHeaders({ ...file, patch: file.patch })}
						comments={comments}
					/>
				</div>
			) : (
				<Quiet>{noPatch}</Quiet>
			)}
		</li>
	);
};

/** A file of the shown PR, whose lines take comments while you can review it at `sha`. */
const ReviewedFile = ({
	shown,
	sha,
	file,
	noPatch,
}: {
	shown: ShownPull;
	sha: string | null;
	file: PullFile;
	noPatch?: string;
}) => {
	const { path, patch } = file;
	const comments = useFileNotes(shown.key, sha, path, patch);
	return <FileRow file={file} comments={comments} {...(noPatch ? { noPatch } : {})} />;
};

/** The PR's changed files, a page at a time. */
export const PullFilesTab = ({ shown }: { shown: ShownPull }) => {
	const { t } = useI18n();

	const files = usePullFiles(shown.device, shown.key);
	const now = useNow(5000);
	const mayReview = useView((s) => reviewerAt(s.view, now, shown.key) !== null);
	const pull = usePull(shown.device, shown.key).data?.summary.pull;
	const sha = mayReview && pull?.state === "open" ? pull.head_sha : null;
	const page = useShownPage(shown, "files");
	const listed = files.data?.pages.flatMap((page) => page.files);
	const gitlab = shown.key.forge === "gitlab";
	return (
		<div className="flex flex-col gap-3">
			<OutLink href={page}>{termsFor(shown.key).open}</OutLink>
			{!listed ? (
				<Status error={files.error} what="files" />
			) : listed.length === 0 ? (
				<Quiet>{t("No files changed")}</Quiet>
			) : (
				<ul aria-label={t("Files")} className="flex flex-col gap-4">
					{listed.map((file) => (
						<ReviewedFile
							key={file.path}
							shown={shown}
							sha={sha}
							file={file}
							{...(gitlab
								? { noPatch: t("GitLab shows no diff for this file.") }
								: {})}
						/>
					))}
				</ul>
			)}
			{files.hasNextPage ? (
				<div>
					<button
						type="button"
						className={SECONDARY}
						disabled={files.isFetchingNextPage}
						onClick={() => void files.fetchNextPage()}
					>
						{files.isFetchingNextPage ? t("Reading more files") : t("Show more files")}
					</button>
				</div>
			) : null}
			{listed && files.isFetchNextPageError && files.error ? (
				<Status error={files.error} what="next files" />
			) : null}
		</div>
	);
};

/** The button that runs one failed check again. */
const Again = ({
	name,
	id,
	busy,
	onRun,
}: {
	name: string;
	id: string;
	busy: boolean;
	onRun: (id: string) => void;
}) => {
	const { t } = useI18n();
	const label = t("Run {{name}} again", { name });
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			disabled={busy}
			onClick={() => onRun(id)}
			className={cn(SECONDARY, "size-[22px] px-0")}
		>
			<RotateCcw aria-hidden size={12} strokeWidth={2.2} />
		</button>
	);
};

const CheckRow = ({ check, children }: { check: PullCheck; children?: ReactNode }) => {
	const { t } = useI18n();
	return (
		<li className="flex min-h-[30px] items-center gap-2 text-[12px]">
			<span title={check.name} className="min-w-0 flex-1 truncate text-foreground">
				{check.name}
			</span>
			<span
				className={cn(
					"shrink-0",
					check.state === "failing" ? "text-status-error-text" : "text-muted-foreground"
				)}
			>
				{CHECK_STATE[check.state]}
			</span>
			{check.url ? (
				<OutLink href={check.url} className="shrink-0">
					{t("Details")}
				</OutLink>
			) : null}
			{children}
		</li>
	);
};

/**
 * Running the shown PR's failed checks again: how, and how it went. `run`
 * is null while your sign-in can't, which the Summary says.
 */
const useRerun = (shown: ShownPull) => {
	const now = useNow(5000);
	const ready = useView((s) => pullSignIn(s.view, now, shown.key).state === "ready");
	const pr = usePull(shown.device, shown.key);
	const rerun = useRerunChecks();
	const { note, follow } = useActing();
	const pull = pr.data?.summary.pull;
	const run =
		ready && pull?.state === "open"
			? (check: string | null) => {
					const at = { key: shown.key, headSha: pull.head_sha };
					void follow(rerun.mutateAsync({ pull: at, check }), "rerun");
				}
			: null;
	return { run, busy: rerun.isPending, note };
};

/** What the GitHub App lacks to run checks again, and the way to its page. */
const NeedsActions = ({ device }: { device: ShownPull["device"] }) => {
	const { t } = useI18n();
	const slug = useView((s) => appSlugOn(s.view, device));
	return (
		<p className="text-[11.5px] text-muted-foreground">
			{t(
				"To run failed checks again from here, set Actions to Read and write on your GitHub App and accept the change."
			)}{" "}
			{slug ? (
				<OutLink href={`${appSettingsUrl(slug)}/permissions`} className="text-[11.5px]">
					{t("Open its permissions")}
				</OutLink>
			) : null}
		</p>
	);
};

/** The PR's checks on its head, grouped by how each stands. */
export const PullChecksTab = ({ shown }: { shown: ShownPull }) => {
	const { t } = useI18n();

	const checks = usePullChecks(shown.device, shown.key);
	const readers = useReaders(shown);
	const rerun = useRerun(shown);
	if (!checks.data) return <Status error={checks.error} what="checks" />;
	const { state, checks: all } = checks.data;
	const gitlab = shown.key.forge === "gitlab";
	if (state === "unknown" && !gitlab)
		return <UnknownChecksBanner repo={shown.key.repo} device={shown.device} />;
	if (all.length === 0)
		return (
			<Quiet>
				{gitlab
					? t("No pipeline on this merge request")
					: t("No checks on this pull request")}
			</Quiet>
		);
	return (
		<div className="flex flex-col gap-3">
			<p className="flex items-center gap-1.5 text-[12px] text-secondary-foreground">
				<ChecksMark state={state} />
				{checksLabel(state)}
			</p>
			<StatusNote note={rerun.note} />
			{CHECK_GROUPS.map(({ state: group, title }) => {
				const inGroup = all.filter((check) => check.state === group);
				if (inGroup.length === 0) return null;
				const failing = group === "failing";
				const again = inGroup.filter((check) => check.rerun?.state === "ready");
				const lacks = inGroup.some((check) => check.rerun?.state === "needs_permission");
				return (
					<section key={group} aria-label={title} className="flex flex-col">
						<div className="flex items-center justify-between gap-2 pb-1">
							<h3 className="text-[11.5px] font-[650] text-secondary-foreground">
								{title} {formatNumber(inGroup.length)}
							</h3>
							<span className="flex items-center gap-1.5">
								{rerun.run && again.length > 0 ? (
									<button
										type="button"
										className={cn(SECONDARY, SMALL)}
										disabled={rerun.busy}
										onClick={() => rerun.run?.(null)}
									>
										{t("Re-run failed")}
									</button>
								) : null}
								{failing && inGroup.length > 1 ? (
									<AddToMessage
										shown={shown}
										readers={readers}
										snippet={() => checksSnippet(shown.key, inGroup)}
										label={t("Add all to message")}
									/>
								) : null}
							</span>
						</div>
						{lacks ? <NeedsActions device={shown.device} /> : null}
						<ul>
							{inGroup.map((check) => (
								<CheckRow key={`${check.name}:${check.url ?? ""}`} check={check}>
									{rerun.run && check.rerun?.state === "ready" ? (
										<Again
											name={check.name}
											busy={rerun.busy}
											id={check.rerun.id}
											onRun={rerun.run}
										/>
									) : null}
									{failing ? (
										<AddToMessage
											shown={shown}
											readers={readers}
											snippet={() => checksSnippet(shown.key, [check])}
										/>
									) : null}
								</CheckRow>
							))}
						</ul>
					</section>
				);
			})}
		</div>
	);
};
