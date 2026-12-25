// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The viewer's Summary tab: the PR's description, then what a merge depends
// on, its checks, each reviewer's latest verdict and conflicts, right over
// Merge and Approve as you. While a check failed or still runs, or a
// reviewer asked for changes, Merge names that and asks first; otherwise
// one click merges. Each action is disabled with its reason on a line under
// the buttons. With no sign-in, with one that only reads, or with the device holding it offline,
// the two become one button that opens the PR on its forge, GitHub or
// GitLab. A merge request merges and approves through a device signed in
// to its GitLab host, not through your GitHub sign-in.

import { useI18n } from "@maxhq/shared/i18n";

import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useServices, useSteadyView } from "@/app/services";
import { Markdown } from "@/agent-view/markdown";
import { Button, buttonLook } from "@/components/ui/button";
import { requestConfirm } from "@/components/confirm";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import { StatusNote } from "@/settings/controls";
import type { Note } from "@/settings/result";
import type { MergeMethod, PullDetail, PullReview } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { termsFor } from "@maxhq/shared/forge/terms";
import { approveUnavailableReason, type PullActed } from "@maxhq/shared/pulls/act";
import { checksLine, mergeConcerns, mergeQuestion } from "@maxhq/shared/pulls/concerns";
import { pullSignIn } from "@maxhq/shared/pulls/devices";
import {
	allowedMergeMethods,
	MERGE_METHODS,
	mergeUnavailableReason,
} from "@maxhq/shared/pulls/merge";
import { actedNote, latestVerdicts, mergeability, VERDICT } from "@maxhq/shared/pulls/review";
import { pullPage } from "@maxhq/shared/forge/forges";

import { ChecksMark } from "./look";
import { useApprovePull, useMergePull } from "./queries";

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
	const [picked, setPicked] = useState<MergeMethod | null>(null);
	const [note, setNote] = useState<Note | null>(null);

	const methods = allowedMergeMethods(pr);
	const method = picked && methods.includes(picked) ? picked : methods[0];
	const mergeWhy = mergeUnavailableReason(pr, signIn);
	const approveWhy = approveUnavailableReason(pr, signIn);
	const busy = merge.isPending || approve.isPending;
	// With something against it, Merge isn't the button to reach for.
	const warned = mergeConcerns(pr).length > 0;
	const mergeTone = warned ? "secondary" : "primary";
	const at = { key: pr.summary.key, headSha: pr.summary.pull.head_sha };

	const run = (act: "merge" | "approve", acting: Promise<PullActed>) => {
		setNote(null);
		acting.then(
			(acted) => setNote(actedNote(act, acted)),
			(error: unknown) =>
				setNote({
					text: error instanceof Error ? error.message : String(error),
					error: true,
				})
		);
	};

	if (signIn.state !== "ready") {
		return (
			<div className="flex flex-col gap-1.5">
				<div>
					<a
						href={pullPage(pr.summary.key, pr.summary.pull)}
						target="_blank"
						rel="noreferrer"
						className={buttonLook()}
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

	const mergeWith = async (method: MergeMethod) => {
		if (warned && !(await requestConfirm(services, mergeQuestion(pr, method)))) return;
		run("merge", merge.mutateAsync({ pull: at, method }));
	};

	const reasons = [...new Set([mergeWhy, approveWhy].filter((why) => why !== null))];
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex flex-wrap items-center gap-2">
				<span className="inline-flex">
					<Button
						tone={mergeTone}
						className="rounded-r-none"
						disabled={mergeWhy !== null || busy || !method}
						onClick={() => method && void mergeWith(method)}
					>
						{merge.isPending
							? t("Merging")
							: method
								? MERGE_METHODS[method].title
								: t("Merge")}
					</Button>
					<Menu>
						<MenuTrigger
							render={
								<Button
									tone={mergeTone}
									aria-label={t("Merge method")}
									disabled={mergeWhy !== null || busy}
									className={cn(
										"rounded-l-none px-2",
										warned ? "border-l-0" : "border-l-primary-foreground/20"
									)}
								>
									<ChevronDown aria-hidden size={13} />
								</Button>
							}
						/>
						<MenuPopup width="lg">
							<MenuRadioGroup
								value={method}
								onValueChange={(value: MergeMethod) => setPicked(value)}
							>
								{methods.map((one) => (
									<MenuRadioItem
										key={one}
										value={one}
										label={MERGE_METHODS[one].title}
										detail={MERGE_METHODS[one].description}
									/>
								))}
							</MenuRadioGroup>
						</MenuPopup>
					</Menu>
				</span>
				<Button
					disabled={approveWhy !== null || busy}
					onClick={() => run("approve", approve.mutateAsync({ pull: at }))}
				>
					{approve.isPending ? t("Approving") : t("Approve")}
				</Button>
			</div>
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
