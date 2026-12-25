// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card of a move an agent asks for, its own or another agent's: what
// the move does, what's only another device's word, what becomes of the
// work in its folder, what's short on the device it goes to or to know
// first, what that device has for it, and Approve, Always allow and
// Decline, each with what it does. When the agent's project isn't there, it
// says what gets made first and lets you pick the other kind of place.

import { useI18n } from "@maxhq/shared/i18n";

import { MoveRight, TriangleAlert } from "lucide-react";
import { Fragment, useCallback, useState } from "react";

import type { AttentionAnswer, MoveAsk, Question } from "@maxhq/shared/bindings";
import { moveCard, movePause } from "@maxhq/shared/agent-access/move-card";
import type { PlacePick } from "@maxhq/shared/agent-access/move-place";
import { useSend } from "@maxhq/shared/agent-view/answer";
import { rowName, useRow } from "@maxhq/shared/agent-view/context";
import { useShownFor } from "@maxhq/shared/lib/shown-for";
import { ConsentFacts } from "@/components/consent-facts";
import { cn } from "@/lib/utils";

import { PrimaryButton, SecondaryButton, SendNote, WaitingCard } from "./card";
import { useOptionKeys } from "./option-keys";
import type { ItemOf } from "./types";

const ICON = <MoveRight size={15} strokeWidth={1.9} aria-hidden />;

/** An open question about a move an agent asks for. */
export const MoveCard = ({
	item,
	question,
	ask,
}: {
	item: ItemOf<"question">;
	question: Question;
	ask: MoveAsk;
}) => {
	const { t } = useI18n();
	const [pick, setPick] = useState<PlacePick | null>(null);
	const card = moveCard(ask, question, pick);
	const { makes } = card;
	const { answer } = useRow();
	const name = rowName(useRow());
	const send = useCallback(
		(a: AttentionAnswer) => answer(item.attention, a),
		[answer, item.attention]
	);
	const [state, submit] = useSend(send);
	const busy = state.state === "sending";
	const open = useShownFor(movePause(ask));
	const keys = useOptionKeys({
		count: card.options.length,
		off: busy || !open,
		onSend: (index) => submit(card.options[index]!.answer),
	});

	return (
		<WaitingCard
			label={t("Move request")}
			icon={ICON}
			title={card.title}
			name={name}
			since={item.started_at}
			onKeyDown={keys.onKeyDown}
		>
			<div className="flex flex-col gap-2.5">
				<p className="text-[12.5px] leading-normal text-foreground select-text">
					{card.what}
				</p>
				{card.trust ? (
					<p className="flex items-start gap-1.5 text-[12.5px] leading-normal text-status-busy-text select-text">
						<TriangleAlert
							size={13}
							strokeWidth={2}
							aria-hidden
							className="mt-1 shrink-0"
						/>
						{card.trust}
					</p>
				) : null}
				{makes ? (
					<section
						aria-label={t("What MaxHQ makes there first")}
						className="flex flex-col gap-1.5 rounded-lg border border-border bg-subpanel px-3 py-2.5"
					>
						{makes.choices.length > 0 ? (
							<div
								role="radiogroup"
								aria-label={t("What to make")}
								className="flex flex-wrap gap-1"
							>
								{makes.choices.map((choice) => (
									<button
										key={choice.value}
										type="button"
										role="radio"
										aria-checked={choice.value === makes.pick}
										disabled={busy}
										onClick={() => setPick(choice.value)}
										className={cn(
											"inline-flex h-6 cursor-pointer items-center rounded-md border px-2 text-[11.5px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
											choice.value === makes.pick
												? "border-primary bg-primary/10 text-foreground-strong"
												: "border-input text-secondary-foreground hover:bg-accent"
										)}
									>
										{choice.label}
									</button>
								))}
							</div>
						) : null}
						<p className="text-[12.5px] leading-normal font-medium text-foreground select-text">
							{makes.line}
						</p>
						{makes.why ? (
							<p className="text-[12px] text-secondary-foreground select-text">
								{makes.why}
							</p>
						) : null}
						<p className="text-[12px] text-muted-foreground select-text">
							{makes.note}
						</p>
					</section>
				) : null}
				<ul className="flex flex-col gap-1 text-[12.5px] leading-normal text-foreground">
					{card.work.map((line) => (
						<li key={line} className="select-text">
							{line}
						</li>
					))}
				</ul>
				{card.wall ? (
					<p className="text-[12.5px] leading-normal text-foreground select-text">
						{card.wall}
					</p>
				) : null}
				{card.warnings.length > 0 ? (
					<ul className="flex flex-col gap-1">
						{card.warnings.map((line) => (
							<li
								key={line}
								className="flex items-start gap-1.5 text-[12px] text-status-busy-text select-text"
							>
								<TriangleAlert
									size={13}
									strokeWidth={2}
									aria-hidden
									className="mt-0.5 shrink-0"
								/>
								{line}
							</li>
						))}
					</ul>
				) : null}
				{card.notes.map((line) => (
					<p key={line} className="text-[12px] text-muted-foreground select-text">
						{line}
					</p>
				))}
				<ConsentFacts facts={card.facts} />
			</div>
			<div className="flex flex-col gap-1.5">
				{card.options.map((option, index) => {
					const Button = index === 0 ? PrimaryButton : SecondaryButton;
					return (
						<Fragment key={option.kind}>
							<div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
								<Button
									busy={busy && index === 0}
									disabled={busy || !open}
									option={keys.keyOf(index)}
									title={option.description}
									onClick={() => submit(option.answer)}
								>
									{option.label}
								</Button>
								<span className="min-w-0 flex-1 basis-60 text-[11.5px] text-muted-foreground">
									{option.description}
								</span>
							</div>
						</Fragment>
					);
				})}
			</div>
			<SendNote state={state} name={name} />
		</WaitingCard>
	);
};
