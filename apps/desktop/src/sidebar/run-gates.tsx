// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sidebar's cards for runs that wait for your review, such as a
// release held at its signing step: one row for each, oldest first, under
// the programs asking to get in. A row opens its card in place, with what
// the run is, what it waits on, how long it has waited, and a link that
// opens the run on GitHub, where you review it. The bell and a click on a
// notification open a card here too. A card goes once its run moves on.
// Hidden when none wait.

import { formatNumber, useI18n } from "@maxhq/shared/i18n";

import { ChevronRight, ExternalLink, Stamp } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef } from "react";

import { useView } from "@/app/services";
import { cn } from "@/lib/utils";
import type { RunGate, Timestamp } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	openRunGates,
	reviewOnForgeLabel,
	runGateCard,
	type RunGateCard,
} from "@maxhq/shared/run-gates/gates";
import { formatAgoShort } from "@maxhq/shared/status/format";

import { toggleRunGate, useRunGateOpen } from "./run-gate-store";

/** How often the ages move on. */
const CLOCK_MS = 30_000;

/** The DOM id of a gate's row, which the bell scrolls to. */
export const runGateRowId = (gate: RunGate): string => `run-gate-${gate.id}`;

/** One fact on a card: its label, then what it says. */
const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
	<div className="grid grid-cols-[76px_minmax(0,1fr)] gap-x-2">
		<dt className="text-muted-foreground">{label}</dt>
		<dd className="min-w-0 break-words text-secondary-foreground">{children}</dd>
	</div>
);

/** A gate's card, under its row. */
const Card = ({ card, cardId }: { card: RunGateCard; cardId: string }) => {
	const { t } = useI18n();
	const workflow = card.file ? `${card.workflow} · ${card.file}` : card.workflow;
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
				<Fact label={t("Workflow")}>
					{workflow}
					<span className="text-muted-foreground"> · {card.run}</span>
				</Fact>
				{card.startedBy ? <Fact label={t("Started by")}>{card.startedBy}</Fact> : null}
				<Fact label={card.ref ? t("Ref") : t("Commit")}>
					{card.ref ? (
						<span className="font-medium text-foreground">{card.ref} </span>
					) : null}
					<code className="font-mono text-[11px]">{card.sha}</code>
					{card.commitTitle ? <span> {card.commitTitle}</span> : null}
				</Fact>
				<Fact label={t("Environment")}>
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
			<div className="mt-2 flex items-center justify-end gap-2">
				{/* Reject and Approve go here once MaxHQ answers a review as you. */}
				<a
					href={card.url}
					target="_blank"
					rel="noreferrer"
					className="inline-flex h-6 items-center gap-1 rounded-[5px] border border-input bg-secondary px-2 text-[11.5px] text-foreground hover:bg-accent"
				>
					{reviewOnForgeLabel()}
					<ExternalLink aria-hidden size={11} strokeWidth={2} />
				</a>
			</div>
		</div>
	);
};

/** One gate: its row, and its card while it's open. */
const Gate = ({
	gate,
	card,
	open,
	asked,
	now,
}: {
	gate: RunGate;
	card: RunGateCard;
	open: boolean;
	asked: number;
	now: Timestamp;
}) => {
	const row = useRef<HTMLButtonElement>(null);
	const rowId = runGateRowId(gate);
	const cardId = `${rowId}-card`;
	// The bell or a notification asked for this card: bring it into view.
	useEffect(() => {
		if (!open || asked === 0) return;
		row.current?.scrollIntoView?.({ block: "nearest" });
		row.current?.focus({ preventScroll: true });
	}, [open, asked]);
	return (
		<div>
			<button
				ref={row}
				id={rowId}
				type="button"
				aria-expanded={open}
				aria-controls={open ? cardId : undefined}
				onClick={() => toggleRunGate(gate.id)}
				className="flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-[12.5px] text-secondary-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent"
			>
				<Stamp
					aria-hidden
					size={13}
					strokeWidth={2}
					className="shrink-0 text-status-connecting-text"
				/>
				<span className="min-w-0 flex-1 truncate">{card.title}</span>
				<span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
					{formatAgoShort(gate.since, now)}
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
			{open ? <Card card={card} cardId={cardId} /> : null}
		</div>
	);
};

/** The runs that wait for your review, each opening its card. */
export const RunGates = () => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const now = useNow(CLOCK_MS);
	const { open, asked } = useRunGateOpen();
	const gates = useMemo(
		() => openRunGates(view).map((gate) => ({ gate, card: runGateCard(view, gate, now) })),
		[view, now]
	);
	if (gates.length === 0) return null;
	return (
		<section
			aria-label={t("{{countText}} runs waiting for your review", {
				count: gates.length,
				countText: formatNumber(gates.length),
			})}
			className="mx-1 mb-2.5 flex shrink-0 flex-col gap-0.5"
		>
			{gates.map(({ gate, card }) => (
				<Gate
					key={gate.id}
					gate={gate}
					card={card}
					open={open === gate.id}
					asked={open === gate.id ? asked : 0}
					now={now}
				/>
			))}
		</section>
	);
};
