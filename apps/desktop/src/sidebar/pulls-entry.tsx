// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A project's "Pull requests" entry in the sidebar, with how many of its
// open PRs are ready to merge. It shows only when the project has a PR,
// open, merged or closed, on a device that reads them: one whose GitHub App
// reaches its repository, or for a project on GitLab one signed in to its
// host, where the entry says "Merge requests". It stays while its page is
// open, and after a failed read, since the page is where that read's reason
// shows. The project's menu opens the page when the entry isn't there.

import { useI18n, formatNumber } from "@maxhq/shared/i18n";

import { GitPullRequest } from "lucide-react";
import { memo, useMemo } from "react";
import { shallow } from "zustand/shallow";

import { useViewAt } from "@/app/kept";
import { useUi } from "@/app/services";
import { cn } from "@/lib/utils";
import { usePulls } from "@/pulls/queries";
import type { Forge, Project, Timestamp } from "@maxhq/shared/bindings";
import { gitlabSettingsOf } from "@maxhq/shared/forge/gitlab-settings";
import { projectForge } from "@maxhq/shared/forge/sign-ins";
import { forgeTerms } from "@maxhq/shared/forge/terms";
import { pullsReach } from "@maxhq/shared/pulls/app";
import { pullsDevice } from "@maxhq/shared/pulls/devices";
import { readyCount } from "@maxhq/shared/pulls/list";
import type { ViewState } from "@maxhq/shared/view/replica";

import { ROW_CLOCK_MS } from "./clock";

/**
 * How often the entry reads the lists again, so it comes and goes on its own.
 * The device asks GitHub only for a change since its last read. GitLab
 * counts every request, so a project there is read as often as its device
 * reads its open merge requests, which is a setting of that device.
 */
const READ_EVERY_MS = 60_000;

/** What the entry reads from the view: whether a device reads the PRs, where, and how often. */
type Reach = { readonly reaches: boolean; readonly forge: Forge | null; readonly every: number };

const reachOf = (view: ViewState, project: Project, now: Timestamp): Reach => {
	const forge = projectForge(view, project);
	const device = forge === "gitlab" ? pullsDevice(view, project.id, now) : undefined;
	return {
		reaches: pullsReach(view, project, now),
		forge,
		every: device ? gitlabSettingsOf(view, device).list_minutes * 60_000 : READ_EVERY_MS,
	};
};

/**
 * The project's Pulls entry, or nothing when no device reads its PRs or it
 * has none. It keeps what it reads from the view while that stays the same,
 * so a busy agent's changes don't redraw it.
 */
const PullsEntryView = ({ project }: { project: Project }) => {
	const { t } = useI18n();

	const { reaches, forge, every } = useViewAt(
		ROW_CLOCK_MS,
		(view, now) => reachOf(view, project, now),
		shallow,
		[project]
	);
	const gitlab = forge === "gitlab";
	const list = usePulls(reaches ? project.id : undefined, "open", every);
	// Merged and closed PRs only matter once none is open, so most projects
	// read one list.
	const noneOpen = list.data?.length === 0;
	const closed = usePulls(reaches && noneOpen ? project.id : undefined, "closed", every);
	const openPulls = useUi((s) => s.openPulls);
	const showing = useUi((s) => s.mode === "projects" && s.pullsOf === project.id);
	const ready = useMemo(() => (list.data ? readyCount(list.data) : 0), [list.data]);
	const anyOpen = (list.data?.length ?? 0) > 0;
	const anyClosed = noneOpen && (closed.data?.length ?? 0) > 0;
	const failed = list.isError || (noneOpen && closed.isError);
	if (!reaches || !(anyOpen || anyClosed || showing || failed)) return null;
	const counted = { count: ready, countText: formatNumber(ready) };
	return (
		<button
			type="button"
			aria-current={showing ? "page" : undefined}
			title={
				ready > 0
					? gitlab
						? t("{{countText}} merge requests ready to merge", counted)
						: t("{{countText}} pull requests ready to merge", counted)
					: undefined
			}
			onClick={() => openPulls(project.id)}
			className={cn(
				"flex h-6 shrink-0 items-center gap-2 rounded-md pr-2 pl-[22px] text-left text-[12.5px] text-secondary-foreground hover:bg-accent hover:text-foreground",
				showing && "bg-selected text-foreground"
			)}
		>
			<GitPullRequest aria-hidden size={13} strokeWidth={2} className="shrink-0" />
			<span className="min-w-0 flex-1 truncate">{forgeTerms(forge).list}</span>
			{ready > 0 ? (
				<span
					aria-label={t("{{ready}} ready to merge", { ready: formatNumber(ready) })}
					className="shrink-0 rounded-[5px] bg-status-ready/15 px-1.5 text-[11px] font-[600] text-status-ready-text tabular-nums"
				>
					{formatNumber(ready)}
				</span>
			) : null}
		</button>
	);
};

export const PullsEntry = memo(PullsEntryView);
