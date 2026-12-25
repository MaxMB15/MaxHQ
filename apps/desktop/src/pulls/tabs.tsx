// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The viewer's Files, Checks and Conversation tabs. Files come a page at a
// time, each with its diff. Checks group as failing, pending, passing and
// skipped. A failing check or a comment goes in the message of an agent
// linked to the PR. Replying and line reviews go through the PR's forge,
// GitHub or GitLab, whose page each tab links to.

import { t, useI18n, formatNumber } from "@maxhq/shared/i18n";

import { Menu } from "@base-ui/react/menu";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useMemo } from "react";

import { DiffView } from "@/agent-view/diff-view";
import { Markdown } from "@/agent-view/markdown";
import { openAgent } from "@/app/open-agent";
import { useServices, useView } from "@/app/services";
import { MENU_ITEM, MENU_POPUP } from "@/composer";
import { cn } from "@/lib/utils";
import { SECONDARY } from "@/settings/controls";
import type { Agent, PullCheck, PullFile } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { CHECK_GROUPS, CHECK_STATE, checksLabel, FILE_STATUS } from "@maxhq/shared/pulls/look";
import { pullPage, type PullPage } from "@maxhq/shared/forge/forges";
import { termsFor } from "@maxhq/shared/forge/terms";
import type { SnippetPill } from "@maxhq/shared/pills/draft";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { checksSnippet, commentSnippet, pullReaders } from "@maxhq/shared/pulls/to-agent";
import { formatWhen } from "@maxhq/shared/status/format";
import type { ShownPull } from "@maxhq/shared/ui/store";

import { FileLine } from "./file-line";
import { ChecksMark, OutLink, UnknownChecksBanner } from "./look";
import { usePull, usePullChecks, usePullComments, usePullFiles } from "./queries";

/**
 * The shown PR's page on its forge, or a part of it: the page maxd read
 * once the PR itself is read, else the one its key names.
 */
const useShownPage = (shown: ShownPull, page?: PullPage): string => {
	const pr = usePull(shown.device, shown.key);
	return pullPage(shown.key, pr.data?.summary.pull, page);
};

/** A tab's loading line, or its failure in words. */
const Status = ({ error, what }: { error: Error | null; what: string }) => {
	const { t } = useI18n();
	return error ? (
		<p role="alert" className="text-[12.5px] text-status-error-text">
			{t("Couldn't read the {{what}}. {{message}}", { what: what, message: error.message })}
		</p>
	) : (
		<p className="text-[12.5px] text-muted-foreground">
			{t("Reading the {{what}}", { what: what })}
		</p>
	);
};

/** The agents that can take something of the shown PR: the one it's open beside, else each linked one. */
const useReaders = (shown: ShownPull): readonly Agent[] => {
	const { ui } = useServices();
	const view = useView((s) => s.view);
	return useMemo(() => {
		const { pullsOf, selectedAgent } = ui.getState();
		const readers = pullReaders(view, shown.key);
		const beside = pullsOf === null && readers.find((agent) => agent.id === selectedAgent);
		return beside ? [beside] : readers;
	}, [ui, view, shown.key]);
};

const SMALL = "h-[22px] px-2 text-[11.5px]";

/**
 * Puts something of the PR in an agent's message, where you can add to it
 * before it goes. With several agents you pick one, and the PR opens beside
 * the agent it went to.
 */
const AddToMessage = ({
	shown,
	readers,
	snippet,
	label = t("Add to message"),
}: {
	shown: ShownPull;
	readers: readonly Agent[];
	snippet: () => SnippetPill;
	label?: string;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const add = (agent: Agent) => {
		quoteInbox.send(agent.id, snippet(), true);
		openAgent(services, agent.id);
		services.ui.getState().openPull(shown);
	};
	const [only] = readers;
	if (!only) return null;
	if (readers.length === 1)
		return (
			<button
				type="button"
				title={t("Goes in your message to {{agent}}", { agent: only.title })}
				className={cn(SECONDARY, SMALL)}
				onClick={() => add(only)}
			>
				{label}
			</button>
		);
	return (
		<Menu.Root>
			<Menu.Trigger className={cn(SECONDARY, SMALL)}>
				{label}
				<ChevronDown aria-hidden size={11} strokeWidth={2.4} />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-[130]">
					<Menu.Popup className={cn(MENU_POPUP, "w-[240px]")}>
						{readers.map((agent) => (
							<Menu.Item
								key={agent.id}
								className={MENU_ITEM}
								onClick={() => add(agent)}
							>
								<span className="min-w-0 truncate text-[12.5px] font-[550]">
									{agent.title}
								</span>
							</Menu.Item>
						))}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
};

const Quiet = ({ children }: { children: ReactNode }) => {
	useI18n();
	return <p className="text-[12.5px] text-muted-foreground">{children}</p>;
};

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
}: {
	file: PullFile;
	noPatch?: string;
}) => {
	useI18n();
	return (
		<li className="flex flex-col gap-1.5">
			<div className="flex min-w-0 items-center gap-2 text-[12px]">
				<FileLine status={FILE_STATUS[file.status]} path={file.path} size={file} />
			</div>
			{file.patch ? (
				<div className="overflow-hidden rounded-[7px] border border-sidebar-border">
					<DiffView patch={withHeaders({ ...file, patch: file.patch })} />
				</div>
			) : (
				<Quiet>{noPatch}</Quiet>
			)}
		</li>
	);
};

/** The PR's changed files, a page at a time. */
export const PullFilesTab = ({ shown }: { shown: ShownPull }) => {
	const { t } = useI18n();

	const files = usePullFiles(shown.device, shown.key);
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
						<FileRow
							key={file.path}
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

const CheckRow = ({ check, children }: { check: PullCheck; children?: ReactNode }) => {
	const { t } = useI18n();
	return (
		<li className="flex min-h-[30px] items-center gap-2 text-[12px]">
			<span className="min-w-0 flex-1 truncate text-foreground">{check.name}</span>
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

/** The PR's checks on its head, grouped by how each stands. */
export const PullChecksTab = ({ shown }: { shown: ShownPull }) => {
	const { t } = useI18n();

	const checks = usePullChecks(shown.device, shown.key);
	const readers = useReaders(shown);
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
			{CHECK_GROUPS.map(({ state: group, title }) => {
				const inGroup = all.filter((check) => check.state === group);
				if (inGroup.length === 0) return null;
				const failing = group === "failing";
				return (
					<section key={group} aria-label={title} className="flex flex-col">
						<div className="flex items-center justify-between gap-2 pb-1">
							<h3 className="text-[11.5px] font-[650] text-secondary-foreground">
								{title} {formatNumber(inGroup.length)}
							</h3>
							{failing && inGroup.length > 1 ? (
								<AddToMessage
									shown={shown}
									readers={readers}
									snippet={() => checksSnippet(shown.key, inGroup)}
									label={t("Add all to message")}
								/>
							) : null}
						</div>
						<ul>
							{inGroup.map((check) => (
								<CheckRow key={`${check.name}:${check.url ?? ""}`} check={check}>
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

/** The PR's conversation, oldest first, with a link to reply on its forge. */
export const PullConversationTab = ({ shown }: { shown: ShownPull }) => {
	const { t } = useI18n();

	const comments = usePullComments(shown.device, shown.key);
	const readers = useReaders(shown);
	const page = useShownPage(shown);
	const now = useNow(60_000);
	return (
		<div className="flex flex-col gap-3">
			<OutLink href={page}>
				{shown.key.forge === "gitlab" ? t("Reply on GitLab") : t("Reply on GitHub")}
			</OutLink>
			{!comments.data ? (
				<Status error={comments.error} what="conversation" />
			) : comments.data.length === 0 ? (
				<Quiet>{t("No comments yet")}</Quiet>
			) : (
				<ul aria-label={t("Comments")} className="flex flex-col gap-3">
					{comments.data.map((comment) => (
						<li
							key={comment.id}
							className="flex flex-col gap-1 rounded-[9px] border border-sidebar-border bg-card px-3 py-2"
						>
							<div className="flex min-w-0 items-center gap-2 text-[11.5px]">
								<span className="font-[600] text-foreground">{comment.author}</span>
								<span className="shrink-0 text-muted-foreground">
									{formatWhen(comment.at, now)}
								</span>
								<span className="ml-auto shrink-0">
									<AddToMessage
										shown={shown}
										readers={readers}
										snippet={() => commentSnippet(shown.key, comment)}
									/>
								</span>
							</div>
							{comment.path ? (
								<p className="font-mono text-[11.5px] break-all text-muted-foreground">
									{comment.line === null
										? comment.path
										: `${comment.path}:${comment.line}`}
								</p>
							) : null}
							<Markdown text={comment.body} />
						</li>
					))}
				</ul>
			)}
		</div>
	);
};
