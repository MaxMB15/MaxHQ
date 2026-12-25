// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Follows the behavior of MIT-licensed code listed in THIRD_PARTY_NOTICES: the
// banner for a folder whose clone is still running, with Stop, or that failed
// or was stopped, with what to do about it, Retry and Remove, and for the files
// a copy couldn't place there until you dismiss them. Agents can't start in the folder until
// the clone is done.

import { Download, FileX } from "lucide-react";
import { useCallback } from "react";

import { useServices, useView } from "@/app/services";
import { CopyField } from "@/components/copy-field";
import type { Workspace, WorkspaceId } from "@maxhq/shared/bindings";
import { clonePlace, cloneWording } from "@maxhq/shared/clone/words";
import type { ActionResult, CloneState, PlaceFailure } from "@maxhq/shared/data/source";
import { cn } from "@/lib/utils";
import { sentence } from "@maxhq/shared/status/format";
import { dismissMissed, missedTitle, useMissed } from "@maxhq/shared/workspaces/missed";
import { cloneOf } from "@maxhq/shared/workspaces/state";

import { useSend } from "@maxhq/shared/agent-view/answer";
import { Spinner } from "./icons";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

const BUTTON =
	"inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[12px] whitespace-nowrap disabled:cursor-default disabled:opacity-60";
const QUIET = cn(BUTTON, "border border-input bg-secondary text-foreground hover:bg-accent");
const LOUD = cn(
	BUTTON,
	"bg-primary font-semibold text-primary-foreground shadow-lit hover:bg-primary/90"
);

/** A bar for how far something has got, out of 100. */
export const Bar = ({ label, percent }: { label: string; percent: number | null }) => {
	useI18n();
	return (
		<div
			role="progressbar"
			aria-label={label}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={percent ?? undefined}
			className="h-1 overflow-hidden rounded-full bg-track"
		>
			<div
				className={cn(
					"h-full rounded-full bg-status-connecting transition-[width] duration-300",
					percent === null && "animate-pulse"
				)}
				style={{ width: `${percent ?? 100}%` }}
			/>
		</div>
	);
};

/** The section the banner's two looks share. */
const Frame = ({
	label,
	icon,
	title,
	children,
	actions,
	failure,
}: {
	label: string;
	icon: React.ReactNode;
	title: string;
	children: React.ReactNode;
	actions: React.ReactNode;
	failure: string | null;
}) => {
	useI18n();
	return (
		<section
			aria-label={label}
			data-card={title}
			className="mx-auto flex w-full max-w-[744px] items-start gap-[11px] rounded-[10px] border border-input bg-card py-2.5 pr-3 pl-3.5"
		>
			<span
				aria-hidden
				className="mt-px grid size-[26px] shrink-0 place-items-center rounded-md border border-input bg-hover-card text-secondary-foreground"
			>
				{icon}
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-[3px]">
				<h3 className="text-[13px] font-semibold text-foreground-strong">{title}</h3>
				{children}
				{failure ? (
					<p role="alert" className="text-[11.5px] text-status-error-text">
						{failure}
					</p>
				) : null}
			</div>
			<div className="flex shrink-0 items-center gap-1.5 self-center">{actions}</div>
		</section>
	);
};

/** The files a copy couldn't place, until you dismiss them. */
const Missed = ({
	workspace,
	failed,
}: {
	workspace: WorkspaceId;
	failed: readonly PlaceFailure[];
}) => {
	useI18n();
	const { source } = useServices();
	return (
		<Frame
			label={translate("Files not copied")}
			icon={<FileX size={13} strokeWidth={2.2} />}
			title={missedTitle(failed.length)}
			failure={null}
			actions={
				<button
					type="button"
					className={QUIET}
					onClick={() => dismissMissed(source, workspace)}
				>
					{translate("Dismiss")}
				</button>
			}
		>
			<ul className="flex max-h-28 flex-col gap-px overflow-y-auto">
				{failed.map((f) => (
					<li
						key={f.path}
						className="flex items-baseline gap-2 text-[12px] leading-[1.45]"
					>
						<span className="min-w-0 truncate font-mono text-[11.5px] text-terminal">
							{f.path}
						</span>
						<span className="min-w-0 flex-1 truncate text-muted-foreground">
							{sentence(f.reason)}
						</span>
					</li>
				))}
			</ul>
		</Frame>
	);
};

/** What a button does to the clone, and what it says when that got lost on the way. */
type CloneStep = {
	readonly call: (id: WorkspaceId) => Promise<ActionResult>;
	readonly lost: string;
};

const notDone = ({ lost }: CloneStep): string => lost;

/** The clone's state, with what you can do about it. */
const Clone = ({ workspace, clone }: { workspace: Workspace; clone: CloneState }) => {
	useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const [state, run] = useSend<CloneStep>(
		useCallback(({ call }) => call(workspace.id), [workspace.id]),
		notDone
	);
	const busy = state.state === "sending";
	const { title, body, command, said } = cloneWording(clone, clonePlace(view, workspace));

	const spinner = busy ? (
		<Spinner size={11} className="border-primary-foreground/30 border-t-primary-foreground" />
	) : null;

	return (
		<Frame
			label={translate("Clone")}
			icon={<Download size={13} strokeWidth={2.2} />}
			title={title}
			failure={state.state === "failed" ? state.message : null}
			actions={
				clone.state === "cloning" ? (
					<button
						type="button"
						className={QUIET}
						disabled={busy}
						onClick={() =>
							run({
								call: source.cancelClone,
								lost: translate("Couldn't stop the clone."),
							})
						}
					>
						{translate("Stop")}
					</button>
				) : (
					<>
						<button
							type="button"
							className={QUIET}
							disabled={busy}
							onClick={() =>
								run({
									call: source.removeClone,
									lost: translate("Couldn't remove the folder."),
								})
							}
						>
							{translate("Remove")}
						</button>
						<button
							type="button"
							className={LOUD}
							disabled={busy}
							onClick={() =>
								run({
									call: source.retryClone,
									lost: translate("Couldn't retry the clone."),
								})
							}
						>
							{spinner}
							{translate("Retry")}
						</button>
					</>
				)
			}
		>
			<p className="selectable text-[12px] leading-[1.45] text-muted-foreground">{body}</p>
			{command ? (
				<CopyField
					value={command}
					label={translate("Command")}
					copyLabel={translate("Copy command")}
					className="my-1"
				/>
			) : null}
			{said ? (
				<p className="selectable font-mono text-[11px] leading-[1.45] break-words text-subtle-foreground">
					{said}
				</p>
			) : null}
			{clone.state === "cloning" ? (
				<div className="mt-1">
					<Bar label={translate("Clone")} percent={clone.percent} />
				</div>
			) : null}
		</Frame>
	);
};

/**
 * A workspace's clone banner, or nothing once the clone is done and every
 * file it was copied with landed.
 */
export const CloneBanner = ({
	workspace,
	className,
}: {
	workspace: WorkspaceId;
	className?: string;
}) => {
	useI18n();
	const { source } = useServices();
	const found = useView((s) => s.view.tables.workspace.get(workspace));
	const clone = found ? cloneOf(found) : null;
	const missed = useMissed(source, workspace);
	if (!clone && missed.length === 0) return null;
	return (
		<div className={cn("flex flex-col gap-2", className)}>
			{found && clone ? <Clone workspace={found} clone={clone} /> : null}
			{missed.length > 0 ? <Missed workspace={workspace} failed={missed} /> : null}
		</div>
	);
};
