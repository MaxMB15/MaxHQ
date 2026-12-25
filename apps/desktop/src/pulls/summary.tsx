// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The viewer's Summary tab: the PR's description, then what a merge depends
// on, its checks, each reviewer's latest verdict and conflicts, right over
// Merge and Approve as you. While only checks stand in the way, Merge has
// the forge merge these commits once they pass, where the repository allows
// that, and says so when new ones turned that off. With
// anything else against it, it names that and asks first; otherwise one
// click merges. Each action is disabled with its reason on a line under the
// buttons. With no sign-in, with one that only reads, or with the device
// holding it offline, the two become one button that opens the PR on its
// forge, GitHub or GitLab. A merge request merges and approves through a
// device signed in to its GitLab host, not through your GitHub sign-in.

import { useI18n } from "@maxhq/shared/i18n";

import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useServices, useSteadyView } from "@/app/services";
import { Markdown } from "@/agent-view/markdown";
import { requestConfirm } from "@/components/confirm";
import { MENU_ITEM, MENU_POPUP } from "@/composer";
import { cn } from "@/lib/utils";
import { PRIMARY, SECONDARY, StatusNote } from "@/settings/controls";
import type { MergeMethod, PullDetail, PullReview } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { termsFor } from "@maxhq/shared/forge/terms";
import { useActing } from "@maxhq/shared/pulls/acting";
import { approveUnavailableReason } from "@maxhq/shared/pulls/act";
import { checksLine, mergeOffer, mergeQuestion } from "@maxhq/shared/pulls/concerns";
import { pullSignIn } from "@maxhq/shared/pulls/devices";
import {
	allowedMergeMethods,
	MERGE_METHODS,
	mergeUnavailableReason,
} from "@maxhq/shared/pulls/merge";
import { latestVerdicts, mergeability, VERDICT } from "@maxhq/shared/pulls/review";
import { autoMergeNow, forTheseCommits } from "@maxhq/shared/pulls/waits";
import { pullPage } from "@maxhq/shared/forge/forges";

import { ChecksMark } from "./look";
import { useApprovePull, useAutoMerge, useMergePull } from "./queries";

/** One thing a merge depends on, and how it stands. */
const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
	<div className="contents">
		<dt className="text-muted-foreground">{label}</dt>
		<dd className="min-w-0 text-foreground">{children}</dd>
	</div>
);

const Reviews = ({ reviews }: { reviews: readonly PullReview[] }) => {
	const { t } = useI18n();

	const shown = latestVerdicts(reviews);
	if (shown.length === 0)
		return <span className="text-muted-foreground">{t("No reviews yet")}</span>;
	return (
		<ul aria-label={t("Reviews")} className="flex flex-col gap-1">
			{shown.map((review) => (
				<li key={review.author} className="flex flex-wrap items-center gap-x-2">
					<span>{review.author}</span>
					<span
						className={cn(
							review.verdict === "approved" && "text-status-ready-text",
							review.verdict === "changes_requested" && "text-status-busy-text",
							(review.verdict === "commented" || review.verdict === "dismissed") &&
								"text-muted-foreground"
						)}
					>
						{VERDICT[review.verdict]}
					</span>
				</li>
			))}
		</ul>
	);
};

const Actions = ({ pr }: { pr: PullDetail }) => {
	const { t } = useI18n();

	const services = useServices();
	const view = useSteadyView();
	const now = useNow(5000);
	const signIn = pullSignIn(view, now, pr.summary.key);
	const merge = useMergePull();
	const approve = useApprovePull();
	const autoMerge = useAutoMerge();
	const [picked, setPicked] = useState<MergeMethod | null>(null);
	const { note, follow } = useActing();

	const methods = allowedMergeMethods(pr);
	const method = picked && methods.includes(picked) ? picked : methods[0];
	const mergeWhy = mergeUnavailableReason(pr, signIn);
	const approveWhy = approveUnavailableReason(pr, signIn);
	const busy = merge.isPending || approve.isPending || autoMerge.isPending;
	const offer = mergeOffer(pr);
	const auto = autoMergeNow(view, pr, now);
	// With something against it, Merge isn't the button to reach for.
	const quiet = offer.kind === "ask" || auto.on !== null;
	const mergeLook = quiet ? SECONDARY : PRIMARY;
	const at = { key: pr.summary.key, headSha: pr.summary.pull.head_sha };

	if (signIn.state !== "ready") {
		return (
			<div className="flex flex-col gap-1.5">
				<div>
					<a
						href={pullPage(pr.summary.key, pr.summary.pull)}
						target="_blank"
						rel="noreferrer"
						className={SECONDARY}
					>
						{termsFor(pr.summary.key).open}
					</a>
				</div>
				{mergeWhy ? (
					<p className="text-[11.5px] text-muted-foreground">{mergeWhy}</p>
				) : null}
			</div>
		);
	}

	const mergeNow = async (method: MergeMethod) => {
		if (offer.kind !== "merge" && !(await requestConfirm(services, mergeQuestion(pr, method))))
			return;
		void follow(merge.mutateAsync({ pull: at, method }), "merge");
	};
	const mergeWith = (method: MergeMethod) =>
		offer.kind === "wait"
			? void follow(autoMerge.mutateAsync({ pull: at, method }))
			: void mergeNow(method);

	const reasons = [...new Set([mergeWhy, approveWhy].filter((why) => why !== null))];
	return (
		<div className="flex flex-col gap-1.5">
			{auto.on !== null ? (
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1 pb-1.5 text-[12px]">
					<span className="text-muted-foreground">{t("Auto-merge")}</span>
					<span className="text-foreground">{auto.on}</span>
					<button
						type="button"
						className="text-primary hover:underline disabled:opacity-50"
						disabled={busy}
						onClick={() =>
							void follow(autoMerge.mutateAsync({ pull: at, method: null }))
						}
					>
						{t("Turn off")}
					</button>
					{auto.these ? (
						<span className="basis-full text-[11.5px] text-muted-foreground">
							{forTheseCommits(pr.summary.key)}
						</span>
					) : null}
				</div>
			) : null}
			{auto.note !== null ? (
				<p role="status" className="pb-1.5 text-[12px] text-status-busy-text">
					{auto.note}
				</p>
			) : null}
			<div className="flex flex-wrap items-center gap-2">
				<span className="inline-flex">
					<button
						type="button"
						className={cn(mergeLook, "rounded-r-none")}
						disabled={mergeWhy !== null || busy || !method}
						onClick={() => method && mergeWith(method)}
					>
						{merge.isPending
							? t("Merging")
							: offer.kind === "wait"
								? t("Merge these commits when checks pass")
								: method
									? MERGE_METHODS[method].title
									: t("Merge")}
					</button>
					<Menu.Root>
						<Menu.Trigger
							aria-label={t("Merge method")}
							disabled={mergeWhy !== null || busy}
							className={cn(
								mergeLook,
								"rounded-l-none px-2",
								quiet ? "border-l-0" : "border-l border-primary-foreground/20"
							)}
						>
							<ChevronDown aria-hidden size={13} />
						</Menu.Trigger>
						<Menu.Portal>
							<Menu.Positioner
								side="bottom"
								align="start"
								sideOffset={4}
								className="z-[130]"
							>
								<Menu.Popup className={MENU_POPUP}>
									<Menu.RadioGroup
										value={method}
										onValueChange={(value: MergeMethod) => setPicked(value)}
									>
										{methods.map((one) => (
											<Menu.RadioItem
												key={one}
												value={one}
												className={MENU_ITEM}
											>
												<span className="flex min-w-0 flex-1 flex-col">
													<span className="text-[12.5px] font-[550]">
														{MERGE_METHODS[one].title}
													</span>
													<span className="text-[11px] text-muted-foreground">
														{MERGE_METHODS[one].description}
													</span>
												</span>
												<span className="flex size-3.5 items-center justify-center">
													<Menu.RadioItemIndicator>
														<Check
															aria-hidden
															className="size-3.5 text-primary"
															strokeWidth={2.6}
														/>
													</Menu.RadioItemIndicator>
												</span>
											</Menu.RadioItem>
										))}
									</Menu.RadioGroup>
									{offer.kind === "wait" && method ? (
										<>
											<Menu.Separator className="mx-1 my-[5px] h-px bg-border" />
											<Menu.Item
												className={MENU_ITEM}
												onClick={() => void mergeNow(method)}
											>
												<span className="text-[12.5px] font-[550]">
													{t("Merge now instead…")}
												</span>
											</Menu.Item>
										</>
									) : null}
								</Menu.Popup>
							</Menu.Positioner>
						</Menu.Portal>
					</Menu.Root>
				</span>
				<button
					type="button"
					className={SECONDARY}
					disabled={approveWhy !== null || busy}
					onClick={() => void follow(approve.mutateAsync({ pull: at }), "approve")}
				>
					{approve.isPending ? t("Approving") : t("Approve")}
				</button>
			</div>
			{offer.kind === "wait" && mergeWhy === null ? (
				<p className="text-[11.5px] text-muted-foreground">
					{forTheseCommits(pr.summary.key)}
				</p>
			) : null}
			{offer.kind === "ask" && offer.cantWait !== null && mergeWhy === null ? (
				<p className="text-[11.5px] text-muted-foreground">{offer.cantWait}</p>
			) : null}
			{reasons.map((why) => (
				<p key={why} className="text-[11.5px] text-muted-foreground">
					{why}
				</p>
			))}
			<StatusNote note={note} />
		</div>
	);
};

/** The Summary tab of `pr`. */
export const PullSummaryTab = ({
	pr,
	onChecks,
}: {
	pr: PullDetail;
	/** Goes to the Checks tab. */
	onChecks: () => void;
}) => {
	const { t } = useI18n();

	const { checks, mergeable } = pr.summary.pull;
	const conflicts = mergeability(pr);
	return (
		<div className="flex flex-col gap-4">
			{pr.body?.trim() ? (
				<Markdown text={pr.body} />
			) : (
				<p className="text-[12.5px] text-muted-foreground">{t("No description.")}</p>
			)}
			<section
				aria-label={t("Merging")}
				className="flex flex-col gap-3 border-t border-sidebar-border pt-3"
			>
				<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[12px]">
					<Fact label={t("Checks")}>
						<span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
							<span className="inline-flex items-center gap-1.5">
								<ChecksMark state={checks} />
								{checksLine(pr)}
							</span>
							{checks === "none" ? null : (
								<button
									type="button"
									onClick={onChecks}
									className="text-primary hover:underline"
								>
									{t("Show checks")}
								</button>
							)}
						</span>
					</Fact>
					<Fact label={t("Reviews")}>
						<Reviews reviews={pr.reviews} />
					</Fact>
					{conflicts ? (
						<Fact label={t("Conflicts")}>
							<span
								className={
									mergeable === "conflicting"
										? "text-status-error-text"
										: "text-muted-foreground"
								}
							>
								{conflicts}
							</span>
						</Fact>
					) : null}
				</dl>
				<Actions pr={pr} />
			</section>
		</div>
	);
};
