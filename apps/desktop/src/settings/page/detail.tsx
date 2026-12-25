// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A view of its own in Settings, in place of the group, with Back: a login,
// a project, the skills library, scheduled tasks, local models or the CLIs.

import { ArrowLeft } from "lucide-react";
import type { CSSProperties } from "react";

import { useServices, useView } from "@/app/services";
import { ClisSettingsPage } from "@/clis/clis-page";
import { CopyIcon } from "@/components/copy-field";
import { Button } from "@/components/ui/button";
import { SkillsSettingsPage } from "@/skills/library-page";
import type { DeviceId, ProjectId } from "@maxhq/shared/bindings";
import type { SettingsDetail } from "@maxhq/shared/guide/settings-link";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { LOGIN_HINT } from "@maxhq/shared/settings/login-steps";

import { ClaudeLogin } from "../claude-login";
import { CodexLogin } from "../codex-login";
import { CursorLogin } from "../cursor-login";
import { GithubLogin } from "../github-login";
import { GitlabLogin } from "../gitlab-login";
import { LocalModelsSettingsPage } from "../local-models-settings";
import { LOGIN_STEPS } from "../login-steps";
import { OpenRouterLogin } from "../openrouter-login";
import { ProjectSettingsPage } from "../project-settings";
import { ScheduledTasksSettingsPage } from "../scheduled-tasks-settings";
import { back } from "../store";
import { ownViews } from "./cards";

const DetailHeader = ({
	title,
	hint,
	mono,
	copy,
}: {
	title: string;
	hint: string;
	mono?: boolean;
	/** Text the hint's copy icon copies, when it has one. */
	copy?: string;
}) => {
	useI18n();
	return (
		<header className="flex flex-col gap-1">
			<h2 className="text-[18px] font-[650] tracking-[-0.01em] text-foreground-strong">
				{title}
			</h2>
			<p
				className={
					mono
						? "font-mono text-xs text-muted-foreground"
						: "text-[12.5px] text-muted-foreground"
				}
			>
				{mono ? <span className="selectable">{hint}</span> : hint}
				{copy ? <CopyIcon text={copy} className="-my-1 ml-1 size-[18px]" /> : null}
			</p>
		</header>
	);
};

const ProjectDetail = ({ id, tab }: { id: ProjectId; tab?: "general" | "skills" }) => {
	useI18n();
	const project = useView((s) => s.view.tables.project.get(id));
	if (!project) {
		return (
			<p className="text-[12.5px] text-muted-foreground">
				{translate("That project is gone.")}
			</p>
		);
	}
	return (
		<>
			<DetailHeader
				title={project.name}
				hint={project.repo ?? translate("No remote")}
				mono
				copy={project.repo ?? undefined}
			/>
			<ProjectSettingsPage project={project.id} tab={tab} />
		</>
	);
};

const DetailBody = ({ detail }: { detail: SettingsDetail }) => {
	useI18n();
	if (detail.kind === "login") {
		const device = detail.device as DeviceId | undefined;
		return (
			<>
				<DetailHeader
					title={LOGIN_STEPS[detail.login].title}
					hint={LOGIN_HINT[detail.login]}
				/>
				{detail.login === "claude" ? <ClaudeLogin device={device} /> : null}
				{detail.login === "codex" ? <CodexLogin /> : null}
				{detail.login === "cursor" ? <CursorLogin device={device} /> : null}
				{detail.login === "openrouter" ? <OpenRouterLogin device={device} /> : null}
				{detail.login === "github" ? <GithubLogin /> : null}
				{detail.login === "gitlab" ? <GitlabLogin device={device} /> : null}
			</>
		);
	}
	if (detail.kind === "project") {
		return <ProjectDetail id={detail.project as ProjectId} tab={detail.tab} />;
	}
	const own = ownViews().find((view) => view.kind === detail.kind);
	return (
		<>
			{own ? <DetailHeader title={own.title} hint={own.hint} /> : null}
			{detail.kind === "skills" ? <SkillsSettingsPage /> : null}
			{detail.kind === "scheduled-tasks" ? <ScheduledTasksSettingsPage /> : null}
			{detail.kind === "local-models" ? <LocalModelsSettingsPage /> : null}
			{detail.kind === "clis" ? (
				<ClisSettingsPage device={detail.device as DeviceId | undefined} />
			) : null}
		</>
	);
};

/** The view of its own, in place of the group, with Back. */
export const Detail = ({ detail }: { detail: SettingsDetail }) => {
	useI18n();
	const services = useServices();
	return (
		<div
			className="min-w-0 flex-1 overflow-y-auto bg-background px-8 pt-4 pb-10"
			style={{ "--dot-surface": "var(--card)" } as CSSProperties}
		>
			<div className="flex max-w-[700px] flex-col gap-[18px]">
				<Button
					tone="ghost"
					size="md"
					aria-keyshortcuts="Escape"
					onClick={() => back(services)}
					className="-ml-2 w-fit"
				>
					<ArrowLeft aria-hidden size={14} strokeWidth={2} />
					{translate("Back")}
				</Button>
				<DetailBody detail={detail} />
			</div>
		</div>
	);
};
