// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card an agent's call opens when it reaches past its grant, built on
// the consent card: what it wants to do to which agent, what that agent
// could then do, the message it would send, and whether you named that
// agent to it. When you did, it offers Allow once, Always and Deny. When
// you never did, it warns harder, puts Deny first and offers nothing
// lasting, which maxd decides and the card keeps.

import { Pin, ShieldAlert, TriangleAlert } from "lucide-react";
import { useCallback } from "react";

import type { AttentionAnswer, Question, ReachAsk } from "@maxhq/shared/bindings";
import { useSend } from "@maxhq/shared/agent-view/answer";
import { consentAnswer } from "@maxhq/shared/agent-view/consent";
import { rowName, useRow } from "@maxhq/shared/agent-view/context";
import { reachCard } from "@maxhq/shared/agent-access/reach-card";
import { ConsentFacts } from "@/components/consent-facts";
import { cn } from "@/lib/utils";

import { PrimaryButton, SecondaryButton, SendNote, WaitingCard } from "./card";
import type { ItemOf } from "./types";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

const ICON = <ShieldAlert size={15} strokeWidth={1.9} aria-hidden />;

/** An open question that asks to let one agent reach another. */
export const ReachCard = ({
	item,
	question,
	ask,
}: {
	item: ItemOf<"question">;
	question: Question;
	ask: ReachAsk;
}) => {
	useI18n();
	const card = reachCard(
		ask,
		question.options.map((option) => option.label)
	);
	const { answer } = useRow();
	const name = rowName(useRow());
	const send = useCallback(
		(a: AttentionAnswer) => answer(item.attention, a),
		[answer, item.attention]
	);
	const [state, submit] = useSend(send);
	const busy = state.state === "sending";
	const [primary, ...others] = card.options;
	const pick = (answer: string) => submit(consentAnswer(question, answer, false));
	const Named = card.strong ? TriangleAlert : Pin;

	return (
		<WaitingCard
			label={translate("Access request")}
			icon={ICON}
			title={card.title}
			name={name}
			since={item.started_at}
		>
			<div className="flex flex-col gap-2.5">
				<p className="text-[12.5px] leading-normal text-foreground select-text">
					{card.risk}
				</p>
				{card.message ? (
					<blockquote className="border-l-2 border-border pl-2.5 text-[12.5px] whitespace-pre-wrap text-secondary-foreground select-text">
						{card.message}
					</blockquote>
				) : null}
				<p
					className={cn(
						"flex items-start gap-1.5 text-[11.5px]",
						card.strong ? "font-medium text-status-error-text" : "text-muted-foreground"
					)}
				>
					<Named size={12} strokeWidth={2} aria-hidden className="mt-0.5 shrink-0" />
					<span>{card.named}</span>
				</p>
				<ConsentFacts facts={card.facts} />
			</div>
			<div className="flex flex-wrap items-center gap-1.5">
				{primary ? (
					<PrimaryButton
						hint={false}
						busy={busy}
						disabled={busy}
						title={primary.description}
						onClick={() => pick(primary.answer)}
					>
						{primary.label}
					</PrimaryButton>
				) : null}
				{others.map((option) => (
					<SecondaryButton
						key={option.answer}
						disabled={busy}
						title={option.description}
						onClick={() => pick(option.answer)}
					>
						{option.label}
					</SecondaryButton>
				))}
			</div>
			<SendNote state={state} name={name} />
		</WaitingCard>
	);
};
