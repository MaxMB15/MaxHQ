// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bar at the bottom of an open PR where you say what you think of it: a
// comment, an approval or a request for changes, with your comments on its
// lines. It goes out under your name once you press Send. A comment with
// nothing on a line goes in the conversation. The bar shows only while your
// sign-in can act, which the Summary tab says otherwise.

import { formatNumber, useI18n } from "@maxhq/shared/i18n";

import { useRef, useState } from "react";

import { useView } from "@/app/services";
import { commandReturnHint } from "@/changes/keys";
import { cn } from "@/lib/utils";
import { PRIMARY, SECONDARY, SEG, SEG_ITEM, StatusNote } from "@/settings/controls";
import type { PullDetail, ReviewAsk } from "@maxhq/shared/bindings";
import { termsFor } from "@maxhq/shared/forge/terms";
import { useNow } from "@maxhq/shared/lib/clock";
import { useActing } from "@maxhq/shared/pulls/acting";
import { notesKey, useWritten } from "@maxhq/shared/pulls/written";
import { reviewerAt } from "@maxhq/shared/pulls/devices";
import { REVIEW_ASKS, reviewBlocked } from "@maxhq/shared/pulls/review";

import { reviewLine, reviewNotes, useReviewNotes } from "./line-notes";
import { SMALL } from "./parts";
import { useCommentOnPull, useReviewPull } from "./queries";
import { Writing } from "./writing";

const Form = ({
	pr,
	login,
	text,
	onText,
	follow,
	onClose,
}: {
	pr: PullDetail;
	login: string;
	text: string;
	onText: (text: string) => void;
	/** Says in the bar how it went, which outlives the form. */
	follow: ReturnType<typeof useActing>["follow"];
	onClose: () => void;
}) => {
	const { t } = useI18n();
	const { key, pull } = pr.summary;
	const [verdict, setVerdict] = useState<ReviewAsk>("comment");
	const { now: notes, old } = useReviewNotes(key, pull.head_sha);
	const comment = useCommentOnPull();
	const review = useReviewPull();

	const at = { key, headSha: pull.head_sha };
	const busy = comment.isPending || review.isPending;
	const says = text.trim() !== "" || notes.length > 0 || verdict === "approve";
	const send = async () => {
		if (!says || busy) return;
		const lines = notes.map(reviewLine);
		const plain = verdict === "comment" && lines.length === 0;
		const sent = plain
			? comment.mutateAsync({ pull: at, thread: null, body: text })
			: review.mutateAsync({ pull: at, verdict, body: text, lines });
		if (!(await follow(sent, plain ? "comment" : "review"))) return;
		// Only what went is dropped, and no comment added to a line meanwhile.
		for (const one of notes) reviewNotes.remove(notesKey(key), one.id);
		onText("");
		onClose();
	};
	return (
		<Writing
			text={text}
			onText={onText}
			label={t("Your review")}
			hint={t("What do you think of it? In Markdown")}
			rows={4}
			busy={busy}
			onSend={() => void send()}
			onClose={onClose}
		>
			<div className="flex flex-wrap items-center gap-2">
				<div role="group" aria-label={t("What the review says")} className={SEG}>
					{REVIEW_ASKS.map((ask) => {
						const why = reviewBlocked(pr, login, ask.value);
						return (
							<button
								key={ask.value}
								type="button"
								className={cn(
									SEG_ITEM,
									"disabled:cursor-default disabled:opacity-50"
								)}
								aria-pressed={verdict === ask.value}
								disabled={why !== null}
								title={why ?? undefined}
								onClick={() => setVerdict(ask.value)}
							>
								{ask.label}
							</button>
						);
					})}
				</div>
				<span className="ml-auto flex items-center gap-1.5">
					<button
						type="button"
						className={cn(SECONDARY, "h-[26px] px-2.5 text-[12px]")}
						onClick={onClose}
					>
						{t("Close")}
					</button>
					<button
						type="button"
						className={cn(PRIMARY, "h-[26px] px-2.5 text-[12px]")}
						title={commandReturnHint()}
						disabled={!says || busy}
						onClick={() => void send()}
					>
						{busy ? t("Sending") : t("Send")}
					</button>
				</span>
			</div>
			<p className="text-[11.5px] text-muted-foreground">
				{notes.length > 0
					? t(
							"Goes out under your name on {{forge}}, with {{countText}} comments on lines.",
							{
								forge: termsFor(key).name,
								count: notes.length,
								countText: formatNumber(notes.length),
							}
						)
					: t("Goes out under your name on {{forge}}.", { forge: termsFor(key).name })}
			</p>
			{old.length > 0 ? (
				<p className="text-[11.5px] text-status-busy-text">
					{t("{{countText}} comments are on an earlier version and stay here.", {
						count: old.length,
						countText: formatNumber(old.length),
					})}{" "}
					<button
						type="button"
						className="underline"
						onClick={() => {
							for (const one of old) reviewNotes.remove(notesKey(key), one.id);
						}}
					>
						{t("Remove them")}
					</button>
				</p>
			) : null}
		</Writing>
	);
};

/** The bar under an open PR's tabs. */
export const ReviewBar = ({ pr }: { pr: PullDetail }) => {
	const { t } = useI18n();
	const now = useNow(5000);
	const { key, pull } = pr.summary;
	const login = useView((s) => reviewerAt(s.view, now, key));
	const [open, setOpen] = useState(false);
	const [text, setText] = useWritten(notesKey(key));
	const { note, follow } = useActing();
	const { now: notes } = useReviewNotes(key, pull.head_sha);
	const button = useRef<HTMLButtonElement>(null);
	if (login === null || pull.state !== "open") return null;
	const begun = notes.length > 0 || text.trim() !== "";
	const close = () => {
		setOpen(false);
		requestAnimationFrame(() => button.current?.focus());
	};
	return (
		<section
			aria-label={t("Review")}
			className="shrink-0 border-t border-sidebar-border bg-subpanel px-4 py-2.5"
		>
			{open ? (
				<>
					<Form
						pr={pr}
						login={login}
						text={text}
						onText={setText}
						follow={follow}
						onClose={close}
					/>
					<StatusNote note={note} className="mt-1.5 block" />
				</>
			) : (
				<div className="flex items-center gap-2">
					<span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
						{notes.length > 0 ? (
							t("{{countText}} comments on lines", {
								count: notes.length,
								countText: formatNumber(notes.length),
							})
						) : (
							<StatusNote note={note} />
						)}
					</span>
					<button
						ref={button}
						type="button"
						className={cn(begun ? PRIMARY : SECONDARY, SMALL)}
						onClick={() => setOpen(true)}
					>
						{begun ? t("Finish the review") : t("Comment or review")}
					</button>
				</div>
			)}
		</section>
	);
};
