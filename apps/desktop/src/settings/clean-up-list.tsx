// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The list of what a device could clean up after finished work: each
// worktree with where it stands, why, and what it takes. What's finished
// has a box to tick and one button removes them all, after a question that
// names every file that's nowhere else. What went is held for some days, and
// can come back or be deleted for good. The first time it also offers to let
// what's certain go by itself.

import { Dialog } from "@base-ui/react/dialog";
import { useState } from "react";

import { useServices } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { Checkbox } from "@/components/ui/checkbox";
import type { CleanUpCall, CleanUpList as Found, CleanUpWorktree } from "@maxhq/shared/bindings";
import { formatSize } from "@maxhq/shared/agent-view/format";
import {
	CLEAN_UP_GROUPS,
	clearQuestion,
	confirmCall,
	confirmQuestion,
	deleteCall,
	deleteQuestion,
	groupWords,
	heldIn,
	picksOf,
	removable,
	removedText,
	removeQuestion,
	sumText,
	worktreeFacts,
	worktreeLines,
	worktreeName,
	worktreesIn,
	workText,
} from "@maxhq/shared/clean-up/clean-up";
import { nameOf } from "@maxhq/shared/folders/path";
import { type CleanUp, modeNow } from "@maxhq/shared/clean-up/settings";
import type { CleanUpLook } from "@maxhq/shared/clean-up/use-clean-up";
import { useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { formatAgo, plural } from "@maxhq/shared/status/format";

import { DANGER, Part, PRIMARY, Row, SECONDARY } from "./controls";

type Act = (call: CleanUpCall) => void;

/** One worktree: its box, name and place, why it stands there, and its buttons. */
const WorktreeRow = ({
	one,
	ticked,
	busy,
	onTick,
	act,
}: {
	one: CleanUpWorktree;
	ticked: boolean;
	busy: boolean;
	onTick: (ticked: boolean) => void;
	act: Act;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const now = useNow(60_000);
	const name = worktreeName(one) ?? one.path;
	const clear = async () => {
		if (await requestConfirm(services, clearQuestion(one))) {
			act({ kind: "clear_builds", paths: [one.path] });
		}
	};
	return (
		<li className="flex items-start gap-3 border-t border-sidebar-border px-4 py-2.5 first:border-t-0">
			{removable(one) ? (
				<Checkbox
					className="mt-0.5"
					aria-label={t("Remove {{name}}", { name })}
					checked={ticked}
					disabled={busy}
					onCheckedChange={(on) => onTick(on)}
				/>
			) : null}
			<div className="selectable min-w-0 flex-1 text-xs text-muted-foreground">
				<p className="truncate text-[12.5px] text-foreground" title={one.path}>
					{name}
					<span className="ml-2 text-xs text-muted-foreground">{nameOf(one.repo)}</span>
				</p>
				{worktreeLines(one).map((line) => (
					<p key={line}>{line}</p>
				))}
				<p>{one.kept ? t("You keep it") : worktreeFacts(one, now)}</p>
			</div>
			{one.clear_builds ? (
				<button
					type="button"
					className={SECONDARY}
					disabled={busy}
					onClick={() => void clear()}
				>
					{t("Clear build folders…")}
				</button>
			) : null}
			<button
				type="button"
				className={SECONDARY}
				disabled={busy}
				aria-label={
					one.kept ? t("Stop keeping {{name}}", { name }) : t("Keep {{name}}", { name })
				}
				onClick={() => act({ kind: "keep", path: one.path, keep: !one.kept })}
			>
				{one.kept ? t("Stop keeping") : t("Keep")}
			</button>
		</li>
	);
};

/** The button that deletes what a device holds for good, after a question. */
export const DeleteHeld = ({ list, busy, act }: { list: Found; busy: boolean; act: Act }) => {
	const { t } = useI18n();
	const services = useServices();
	const held = heldIn(list);
	const ask = async () => {
		if (await requestConfirm(services, deleteQuestion(held))) act(deleteCall(held));
	};
	return (
		<button
			type="button"
			className={SECONDARY}
			disabled={busy || held.length === 0}
			onClick={() => void ask()}
		>
			{t("Delete now…")}
		</button>
	);
};

/** What was removed lately, each with a way back. */
const Removed = ({
	list,
	shown,
	busy,
	act,
}: {
	list: Found;
	shown: CleanUp;
	busy: boolean;
	act: Act;
}) => {
	const { t } = useI18n();
	const now = useNow(60_000);
	if (list.removed.length === 0) return null;
	const held = heldIn(list);
	return (
		<Part
			title={t("Removed lately")}
			hint={t(
				"Bringing a worktree back also brings the files git ignores. MaxHQ leaves it alone from then on."
			)}
		>
			{held.length > 0 ? (
				<Row
					title={t("{{worktrees}} still here", { worktrees: sumText(held) })}
					sub={t("Their disk space is free once they're deleted for good.")}
				>
					<DeleteHeld list={list} busy={busy} act={act} />
				</Row>
			) : null}
			{list.removed.map((one) => {
				const name = worktreeName(one) ?? one.branch ?? one.commit.slice(0, 8);
				return (
					<Row key={one.id} title={name} sub={removedText(one, shown, now)}>
						{one.stuck ? null : (
							<button
								type="button"
								className={SECONDARY}
								disabled={busy}
								aria-label={
									one.taken
										? t("Put {{name}} beside it", { name })
										: t("Bring back {{name}}", { name })
								}
								onClick={() =>
									act({ kind: "bring_back", id: one.id, beside: one.taken })
								}
							>
								{one.taken ? t("Put beside it") : t("Bring back")}
							</button>
						)}
					</Row>
				);
			})}
		</Part>
	);
};

/** The merged branches, by repository. */
const Branches = ({ list, busy, act }: { list: Found; busy: boolean; act: Act }) => {
	const { t } = useI18n();
	const services = useServices();
	if (list.branches.length === 0) return null;
	return (
		<Part
			title={t("Merged branches")}
			hint={t("Every commit in these is in the remote's main branch.")}
		>
			{list.branches.map(({ repo, branches }) => {
				const name = nameOf(repo);
				const count = plural(branches.length, "branch", "branches");
				const ask = async () => {
					const yes = await requestConfirm(services, {
						title: t("Delete {{branches}} of {{name}}?", { branches: count, name }),
						detail: t(
							"Only their names go, and only here: the commits are in the remote's main branch. Removed lately brings a branch back."
						),
						action: t("Delete"),
						lines: {
							label: t("Branches"),
							items: branches.map((one) => one.name),
							note: "",
						},
					});
					if (yes) act({ kind: "delete_branches", repo, branches });
				};
				return (
					<Row key={repo} title={name} sub={count}>
						<button
							type="button"
							className={SECONDARY}
							disabled={busy}
							aria-label={t("Delete the merged branches of {{name}}", { name })}
							onClick={() => void ask()}
						>
							{t("Delete…")}
						</button>
					</Row>
				);
			})}
		</Part>
	);
};

const Body = ({ list, look, shown }: { list: Found; look: CleanUpLook; shown: CleanUp }) => {
	const { t } = useI18n();
	const services = useServices();
	const now = useNow(60_000);
	// What you unticked. What's certain starts ticked, and the rest doesn't.
	const [picked, setPicked] = useState<ReadonlyMap<string, boolean>>(new Map());
	const working = workText(list.working);
	const busy = look.busy || working !== null;
	const act: Act = (call) => void look.act(call);
	const automatic = modeNow(shown) === "automatic";
	const itself = automatic && list.confirmed;
	const isTicked = (one: CleanUpWorktree): boolean =>
		removable(one) && (picked.get(one.path) ?? one.standing === "certain");
	const ticked = list.worktrees.filter(isTicked);

	const remove = async () => {
		if (await requestConfirm(services, removeQuestion(ticked, shown.hold_days))) {
			act({ kind: "remove", worktrees: picksOf(ticked) });
		}
	};
	const confirm = async () => {
		// The yes is to the list the question was about, whatever comes after.
		const yes = confirmCall(list);
		if (yes && (await requestConfirm(services, confirmQuestion(list, shown)))) {
			act(yes);
		}
	};

	return (
		<>
			<div className="flex items-center gap-3 px-4 pb-3 text-xs text-muted-foreground">
				<p className="selectable min-w-0 flex-1" role="status">
					{working ??
						(list.looked_at === null
							? t("Not looked yet")
							: t("Looked {{ago}}", { ago: formatAgo(list.looked_at, now) }))}
					{list.free === null
						? null
						: ` · ${t("{{size}} free", { size: formatSize(list.free) })}`}
				</p>
				<button
					type="button"
					className={SECONDARY}
					disabled={busy || shown.mode === "off"}
					onClick={() => act({ kind: "look_again" })}
				>
					{t("Look again")}
				</button>
			</div>
			{look.error ? (
				<p role="alert" className="selectable px-4 pb-3 text-xs text-status-error-text">
					{look.error}
				</p>
			) : null}
			{automatic && !list.confirmed && list.looked_at !== null ? (
				<div className="mx-4 mb-3 flex items-center gap-4 rounded-[9px] border border-primary/40 bg-primary/8 px-3.5 py-2.5">
					<p className="selectable min-w-0 flex-1 text-xs text-secondary-foreground">
						{t(
							"Nothing goes by itself yet. Check the list, keep what you want to keep, then let finished worktrees go by themselves."
						)}
					</p>
					<button
						type="button"
						className={PRIMARY}
						disabled={busy}
						onClick={() => void confirm()}
					>
						{t("Turn on…")}
					</button>
				</div>
			) : null}
			<div className="min-h-0 flex-1 overflow-y-auto">
				{list.stayed.length > 0 ? (
					<Part title={t("These stayed")}>
						{list.stayed.map((one) => (
							<Row key={one.name} title={nameOf(one.name)} sub={one.reason} />
						))}
					</Part>
				) : null}
				{list.unread?.length ? (
					<Part title={t("MaxHQ couldn't look at these")}>
						{list.unread.map((one) => (
							<Row key={one.name} title={nameOf(one.name)} sub={one.reason} />
						))}
					</Part>
				) : null}
				{CLEAN_UP_GROUPS.map((group) => {
					const worktrees = worktreesIn(list, group);
					if (worktrees.length === 0) return null;
					const { title, hint } = groupWords(group, itself);
					return (
						<Part
							key={group}
							title={`${title} (${worktrees.length})`}
							label={title}
							hint={hint}
						>
							<ul>
								{worktrees.map((one) => (
									<WorktreeRow
										key={one.path}
										one={one}
										ticked={isTicked(one)}
										busy={busy}
										onTick={(on) =>
											setPicked(new Map(picked).set(one.path, on))
										}
										act={act}
									/>
								))}
							</ul>
						</Part>
					);
				})}
				<Branches list={list} busy={busy} act={act} />
				<Removed list={list} shown={shown} busy={busy} act={act} />
			</div>
			<footer className="flex items-center justify-end gap-2.5 border-t border-sidebar-border px-4 py-3">
				<span className="mr-auto text-xs text-muted-foreground">
					{ticked.length > 0 ? sumText(ticked) : t("Nothing ticked")}
				</span>
				<Dialog.Close className={SECONDARY}>{t("Done")}</Dialog.Close>
				<button
					type="button"
					className={DANGER}
					disabled={busy || ticked.length === 0}
					onClick={() => void remove()}
				>
					{t("Remove…")}
				</button>
			</footer>
		</>
	);
};

/** The list in a dialog of its own, over the settings. */
export const CleanUpList = ({
	name,
	shown,
	look,
	open,
	onOpenChange,
}: {
	/** The device's name, as the sidebar shows it. */
	name: string;
	shown: CleanUp;
	look: CleanUpLook;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) => {
	const { t } = useI18n();
	return (
		<Dialog.Root open={open} onOpenChange={onOpenChange}>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-[120] bg-scrim transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup className="fixed top-[8vh] left-1/2 z-[121] flex max-h-[84vh] w-[min(720px,calc(100vw-32px))] -translate-x-1/2 flex-col rounded-xl border border-input bg-card shadow-popup outline-none">
					<header className="px-4 pt-4 pb-2">
						<Dialog.Title className="text-[15px] font-[650] text-foreground-strong">
							{t("Finished work on {{name}}", { name })}
						</Dialog.Title>
						<Dialog.Description className="text-[12.5px] text-muted-foreground">
							{t(
								"The git worktrees of the repositories you use there, whoever made them. Removing one leaves its branch."
							)}
						</Dialog.Description>
					</header>
					{look.list ? <Body list={look.list} look={look} shown={shown} /> : null}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
};
