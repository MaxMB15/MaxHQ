// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sidebar's cards for runs that wait for your review, such as a
// release held at its signing step: one row for each, oldest first, under
// the programs asking to get in. A row opens its card in place, with what
// the run is, what it waits on, how long it has waited, a link that opens
// the run on its forge, and Approve and Reject where the watching device
// answers as you: on GitLab a manual job is run or left instead. Each asks
// first, in a second step on the card that names the environment and the
// jobs and takes an optional comment where the forge keeps one, unless
// Settings say this Mac shouldn't. The bell and a click on a notification
// open a card here too. The sidebar gives the cards only so much room, so
// an open one keeps its row at the top and its buttons at the bottom while
// what's between them scrolls.
//
// Once the forge takes an answer, the gate's row gives way to its review
// in the same place: who answered and when, and the run's jobs as they
// move, until a while after the run ends. Hidden when nothing waits or
// follows.

import { formatNumber, useI18n } from "@maxhq/shared/i18n";

import {
	Check,
	ChevronRight,
	Circle,
	CircleCheck,
	CircleDashed,
	CircleSlash,
	CircleX,
	ExternalLink,
	LoaderCircle,
	Stamp,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";

import { useApprovalPrefs } from "@/app/approval-prefs";
import { useServices, useSteadyView } from "@/app/services";
import { useAskFocus } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { PlainBox } from "@/speech/plain-box";
import type { GateAnswer, RunGate, RunReview, RunState, Timestamp } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	answerable,
	answerHeading,
	answerResult,
	answerRisk,
	answerWords,
	COMMENT_MAX,
	commentToSend,
	openRunReviews,
	runReviewCard,
	type RunReviewCard,
	unanswerableNote,
} from "@maxhq/shared/run-gates/answer";
import { openRunGates, runGateCard, type RunGateCard } from "@maxhq/shared/run-gates/gates";
import { formatAgoShort } from "@maxhq/shared/status/format";
import type { ViewState } from "@maxhq/shared/view/replica";

import { toggleRunGate, useRunGateOpen } from "./run-gate-store";

/** How often the ages move on. */
const CLOCK_MS = 30_000;

// The card's small buttons: the quiet one, the one that says no, and the
// one that goes ahead.
const BUTTON =
	"inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11.5px] disabled:cursor-default disabled:opacity-60";
const QUIET = cn(BUTTON, "border border-input bg-secondary text-foreground hover:bg-accent");
const NO = cn(BUTTON, "border border-input bg-secondary text-status-error-text hover:bg-accent");
const YES = cn(BUTTON, "bg-primary font-semibold text-primary-foreground hover:bg-primary/90");
// The answers' line, which stays in sight as the card scrolls behind it.
const BUTTONS =
	"sticky bottom-0 -mx-2.5 -mb-2 flex flex-wrap items-center justify-end gap-2 rounded-b-md bg-card px-2.5 py-2";

/** The DOM id of a gate's row, which the bell scrolls to. */
export const runGateRowId = (gate: RunGate): string => `run-gate-${gate.id}`;

/** One fact on a card: its label, then what it says. */
const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
	<div className="grid grid-cols-[76px_minmax(0,1fr)] gap-x-2">
		<dt className="text-muted-foreground">{label}</dt>
		<dd className="min-w-0 break-words text-secondary-foreground">{children}</dd>
	</div>
);

/** The link that opens the run on its forge. */
const ForgeLink = ({ url, label }: { url: string; label: string }) => (
	<a href={url} target="_blank" rel="noreferrer" className={QUIET}>
		{label}
		<ExternalLink aria-hidden size={11} strokeWidth={2} />
	</a>
);

/** Where an answer stands on a card: picked and waiting for the second step, or sent. */
type Answering = { readonly answer: GateAnswer; readonly sending: boolean };

/**
 * The second step: what answering does, an optional comment where the
 * forge keeps one, and the button that sends it.
 */
const Step = ({
	card,
	answering,
	first,
	onCancel,
	onSend,
}: {
	card: RunGateCard;
	answering: Answering;
	/** Goes on what takes the focus: the comment, or Cancel without one. */
	first: (element: HTMLElement | null) => void;
	onCancel: () => void;
	onSend: (comment: string) => void;
}) => {
	useI18n();
	const [comment, setComment] = useState("");
	const field = useId();
	// What the answer does shows from its first line, though the focus is
	// further down.
	const form = useRef<HTMLFormElement>(null);
	useEffect(() => form.current?.scrollIntoView?.({ block: "start" }), []);
	const approve = answering.answer === "approve";
	const WORDS = answerWords(card);
	return (
		<form
			ref={form}
			aria-label={answerHeading(card, answering.answer)}
			// Clear of the card's row, which stays at the top.
			className="mt-2 flex scroll-mt-7 flex-col gap-1.5 border-t border-sidebar-border pt-2"
			onSubmit={(event) => {
				event.preventDefault();
				onSend(comment);
			}}
		>
			<p className="font-medium text-foreground">{answerHeading(card, answering.answer)}</p>
			<p className={approve ? "text-status-connecting-text" : "text-secondary-foreground"}>
				{answerRisk(card, answering.answer)}
			</p>
			{WORDS.takesComment ? (
				<>
					<label htmlFor={field} className="text-muted-foreground">
						{WORDS.comment}
					</label>
					<PlainBox>
						<textarea
							ref={first}
							id={field}
							value={comment}
							maxLength={COMMENT_MAX}
							rows={2}
							placeholder={WORDS.commentPlaceholder}
							disabled={answering.sending}
							onChange={(event) => setComment(event.target.value)}
							className="min-h-[44px] resize-y rounded-[5px] border border-input bg-background px-2 py-1 text-[11.5px] text-foreground outline-none focus:border-ring"
						/>
					</PlainBox>
					<p className="text-[11px] text-muted-foreground">{WORDS.publicNote}</p>
				</>
			) : null}
			<div className={BUTTONS}>
				<button
					ref={WORDS.takesComment ? undefined : first}
					type="button"
					className={QUIET}
					onClick={onCancel}
					disabled={answering.sending}
				>
					{WORDS.cancel}
				</button>
				<button
					type="submit"
					className={approve ? YES : NO}
					disabled={answering.sending}
					aria-busy={answering.sending}
				>
					{answering.sending
						? WORDS.sending
						: approve
							? WORDS.approveAndStart
							: WORDS.rejectRun}
				</button>
			</div>
		</form>
	);
};

/** A gate's card, under its row. */
const Card = ({
	gate,
	card,
	cardId,
	view,
}: {
	gate: RunGate;
	card: RunGateCard;
	cardId: string;
	view: ViewState;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const { confirm } = useApprovalPrefs();
	const [answering, setAnswering] = useState<Answering | null>(null);
	const [failure, setFailure] = useState<string | null>(null);
	// The answer you went for last, whose button gets the focus back.
	const [picked, setPicked] = useState<GateAnswer>("approve");
	const { ask, button } = useAskFocus<HTMLButtonElement>(answering !== null && confirm, {
		preventScroll: true,
	});
	const canAnswer = answerable(view, gate);
	const why = unanswerableNote(view, gate);
	const WORDS = answerWords(card);

	const send = async (answer: GateAnswer, comment: string) => {
		setAnswering({ answer, sending: true });
		setFailure(null);
		const said = answerResult(
			await source.answerRunGate(gate.id, answer, commentToSend(comment)),
			gate
		);
		// Once the forge takes it, the gate leaves and its review takes
		// this place; only a refusal stays to be read.
		if (!said.ok) setFailure(said.text);
		setAnswering(null);
	};
	const pick = (answer: GateAnswer) => {
		setFailure(null);
		setPicked(answer);
		if (confirm) setAnswering({ answer, sending: false });
		else void send(answer, "");
	};

	return (
		<div
			id={cardId}
			role="region"
			aria-label={card.title}
			className="mx-1.5 mt-0.5 mb-1 rounded-md border border-sidebar-border bg-card px-2.5 py-2 text-[11.5px]"
		>
			<dl className="flex flex-col gap-1">
				<Fact label={t("Repository")}>
					{card.project ? `${card.project} · ${card.repo}` : card.repo}
				</Fact>
				<Fact label={card.runLabel}>{card.runLine}</Fact>
				{card.startedBy ? <Fact label={t("Started by")}>{card.startedBy}</Fact> : null}
				<Fact label={card.ref ? t("Ref") : t("Commit")}>
					{card.ref ? (
						<span className="font-medium text-foreground">{card.ref} </span>
					) : null}
					<code className="font-mono text-[11px]">{card.sha}</code>
					{card.commitTitle ? <span> {card.commitTitle}</span> : null}
				</Fact>
				<Fact label={card.gateLabel}>
					<span className="font-medium text-foreground">{card.environment}</span>
					{card.reviewers ? (
						<span className="text-muted-foreground">
							{" · "}
							{t("reviewers: {{reviewers}}", { reviewers: card.reviewers })}
						</span>
					) : null}
				</Fact>
				<Fact label={t("Jobs")}>
					{card.jobs.length === 0
						? card.jobsText
						: card.jobs.join(", ") +
							(card.moreJobs > 0
								? ` ${t("+{{count, number}} more", { count: card.moreJobs })}`
								: "")}
				</Fact>
				<Fact label={t("Waiting")}>
					{t("{{duration}}, on {{device}}", {
						duration: card.waited,
						device: card.deviceName,
					})}
				</Fact>
			</dl>
			{card.note ? (
				<p className="mt-1.5 text-[11.5px] text-status-connecting-text">{card.note}</p>
			) : null}
			{why ? <p className="mt-1.5 text-[11.5px] text-muted-foreground">{why}</p> : null}
			{answering && confirm ? (
				<Step
					card={card}
					answering={answering}
					first={ask}
					onCancel={() => setAnswering(null)}
					onSend={(comment) => void send(answering.answer, comment)}
				/>
			) : (
				<>
					{/* Not beside the answers, which leave it no room at the sidebar's width. */}
					<div className="mt-2 flex">
						<ForgeLink url={card.url} label={card.forgeLink} />
					</div>
					{canAnswer ? (
						<div className={BUTTONS}>
							{failure ? (
								<p role="alert" className="w-full text-status-error-text">
									{failure}
								</p>
							) : null}
							<button
								ref={picked === "reject" ? button : undefined}
								type="button"
								className={NO}
								disabled={answering !== null}
								aria-busy={answering?.answer === "reject"}
								onClick={() => pick("reject")}
							>
								{answering?.answer === "reject" ? WORDS.sending : WORDS.reject}
							</button>
							<button
								ref={picked === "approve" ? button : undefined}
								type="button"
								className={YES}
								disabled={answering !== null}
								aria-busy={answering?.answer === "approve"}
								onClick={() => pick("approve")}
							>
								{answering?.answer === "approve" ? WORDS.sending : WORDS.approve}
							</button>
						</div>
					) : null}
				</>
			)}
		</div>
	);
};

/** The mark of a run's or a job's state. */
const StateMark = ({ state, size = 12 }: { state: RunState | null; size?: number }) => {
	switch (state) {
		case "succeeded":
			return <CircleCheck aria-hidden size={size} className="shrink-0 text-status-ready" />;
		case "failed":
			return <CircleX aria-hidden size={size} className="shrink-0 text-status-error" />;
		case "canceled":
		case "skipped":
			return (
				<CircleSlash aria-hidden size={size} className="shrink-0 text-muted-foreground" />
			);
		case "running":
			return (
				<LoaderCircle
					aria-hidden
					size={size}
					className="shrink-0 animate-spin text-status-busy motion-reduce:animate-none"
				/>
			);
		case "waiting":
			return (
				<Stamp aria-hidden size={size} className="shrink-0 text-status-connecting-text" />
			);
		case "queued":
			return (
				<CircleDashed aria-hidden size={size} className="shrink-0 text-muted-foreground" />
			);
		default:
			return <Circle aria-hidden size={size} className="shrink-0 text-muted-foreground" />;
	}
};

/** A review's card, under its row: who answered, and how the run goes since. */
const ReviewCard = ({ card, cardId }: { card: RunReviewCard; cardId: string }) => {
	const { t } = useI18n();
	return (
		<div
			id={cardId}
			role="region"
			aria-label={card.title}
			className="mx-1.5 mt-0.5 mb-1 rounded-md border border-sidebar-border bg-card px-2.5 py-2 text-[11.5px]"
		>
			<p className="text-muted-foreground">{card.place}</p>
			<p className="mt-1 flex items-center gap-1.5 text-secondary-foreground">
				{card.approved ? (
					<Check aria-hidden size={12} className="shrink-0 text-status-ready" />
				) : (
					<CircleX aria-hidden size={12} className="shrink-0 text-status-error" />
				)}
				{card.answered}
			</p>
			<p className="mt-1 flex items-center gap-1.5 font-medium text-foreground">
				<StateMark state={card.state} />
				{card.progress}
			</p>
			{card.jobs.length > 0 ? (
				<ul aria-label={t("Jobs")} className="mt-1.5 flex flex-col gap-0.5">
					{card.jobs.map((job, index) => (
						<li
							// Jobs can share a name, as a matrix's do.
							key={`${job.name}-${index}`}
							className="flex items-center gap-1.5 text-secondary-foreground"
						>
							<StateMark state={job.state} size={11} />
							<span className="min-w-0 truncate">{job.name}</span>
						</li>
					))}
					{card.moreJobs > 0 ? (
						<li className="text-muted-foreground">
							{t("+{{count, number}} more", { count: card.moreJobs })}
						</li>
					) : null}
				</ul>
			) : null}
			<div className="mt-2 flex items-center gap-2">
				<ForgeLink url={card.url} label={card.forgeLink} />
			</div>
		</div>
	);
};

/** One row and, while it's open, its card. */
const Row = ({
	id,
	rowId,
	icon,
	title,
	at,
	open,
	asked,
	now,
	children,
}: {
	id: string;
	rowId: string;
	icon: ReactNode;
	title: string;
	at: Timestamp;
	open: boolean;
	asked: number;
	now: Timestamp;
	children: (cardId: string) => ReactNode;
}) => {
	const whole = useRef<HTMLDivElement>(null);
	const row = useRef<HTMLButtonElement>(null);
	const cardId = `${rowId}-card`;
	// Its card opens under it, past the bottom of the cards' room. The bell or
	// a notification that asked for it gives its row the focus as well.
	useEffect(() => {
		if (!open) return;
		whole.current?.scrollIntoView?.({ block: "nearest" });
		if (asked > 0) row.current?.focus({ preventScroll: true });
	}, [open, asked]);
	return (
		<div ref={whole}>
			<button
				ref={row}
				id={rowId}
				type="button"
				aria-expanded={open}
				aria-controls={open ? cardId : undefined}
				onClick={() => toggleRunGate(id)}
				className={cn(
					"flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-[12.5px] text-secondary-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent",
					open && "sticky top-0 z-10 bg-sidebar"
				)}
			>
				{icon}
				<span className="min-w-0 flex-1 truncate">{title}</span>
				<span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
					{formatAgoShort(at, now)}
				</span>
				<ChevronRight
					aria-hidden
					size={12}
					className={cn(
						"shrink-0 text-muted-foreground transition-transform",
						open && "rotate-90"
					)}
				/>
			</button>
			{open ? children(cardId) : null}
		</div>
	);
};

/** A gate that waits, or a review that follows a run you answered. */
type Entry =
	| { readonly kind: "gate"; readonly gate: RunGate; readonly card: RunGateCard }
	| { readonly kind: "review"; readonly review: RunReview; readonly card: RunReviewCard };

/** The runs that wait for your review, each opening its card, and those you answered. */
export const RunGates = () => {
	const { t } = useI18n();
	const view = useSteadyView();
	const now = useNow(CLOCK_MS);
	const { open, asked } = useRunGateOpen();
	const entries = useMemo(
		(): Entry[] => [
			...openRunGates(view).map((gate): Entry => ({
				kind: "gate",
				gate,
				card: runGateCard(view, gate, now),
			})),
			...openRunReviews(view).map((review): Entry => ({
				kind: "review",
				review,
				card: runReviewCard(view, review, now),
			})),
		],
		[view, now]
	);
	if (entries.length === 0) return null;
	const waiting = entries.filter((entry) => entry.kind === "gate").length;
	return (
		<section
			aria-label={
				waiting > 0
					? t("{{countText}} runs waiting for your review", {
							count: waiting,
							countText: formatNumber(waiting),
						})
					: t("Runs you answered")
			}
			className="mx-1 mb-2.5 flex shrink-0 flex-col gap-0.5 last:mb-0"
		>
			{entries.map((entry) =>
				entry.kind === "gate" ? (
					<Row
						key={`gate-${entry.gate.id}`}
						id={entry.gate.id}
						rowId={runGateRowId(entry.gate)}
						icon={
							<Stamp
								aria-hidden
								size={13}
								strokeWidth={2}
								className="shrink-0 text-status-connecting-text"
							/>
						}
						title={entry.card.title}
						at={entry.gate.since}
						open={open === entry.gate.id}
						asked={open === entry.gate.id ? asked : 0}
						now={now}
					>
						{(cardId) => (
							<Card gate={entry.gate} card={entry.card} cardId={cardId} view={view} />
						)}
					</Row>
				) : (
					<Row
						key={`review-${entry.review.id}`}
						id={entry.review.id}
						rowId={`run-review-${entry.review.id}`}
						icon={<StateMark state={entry.card.state} size={13} />}
						title={entry.card.title}
						at={entry.review.at}
						// A gate asked again after you answered it takes the card.
						open={
							open === entry.review.id && !view.tables.run_gate.has(entry.review.id)
						}
						asked={open === entry.review.id ? asked : 0}
						now={now}
					>
						{(cardId) => <ReviewCard card={entry.card} cardId={cardId} />}
					</Row>
				)
			)}
		</section>
	);
};
