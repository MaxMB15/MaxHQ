// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card an agent's call opens when it reaches past its grant, built on
// the consent card: what it wants to do to which agent, what that agent
// could then do, the message it would send, and whether you named that
// agent to it. When you did, it offers Allow once, Always and Deny, and
// Time limit when maxd takes one, which asks how long first. When you never
// did, it warns harder, puts Deny first and offers nothing lasting, which
// maxd decides and the card keeps.

import { Pin, ShieldAlert, TriangleAlert } from "lucide-react";
import { useCallback, useState } from "react";

import type { AttentionAnswer, Question, ReachAsk } from "@maxhq/shared/bindings";
import { useSend } from "@maxhq/shared/agent-view/answer";
import { consentAnswer } from "@maxhq/shared/agent-view/consent";
import { rowName, useRow } from "@maxhq/shared/agent-view/context";
import { reachCard, type ReachOption } from "@maxhq/shared/agent-access/reach-card";
import { timeLimitAnswer } from "@maxhq/shared/agent-access/time-limit";
import { ConsentFacts } from "@/components/consent-facts";
import { cn } from "@/lib/utils";

import { PrimaryButton, SecondaryButton, SendNote, WaitingCard } from "./card";
import { TimeLimitDialog } from "./time-limit-dialog";
import { useOptionKeys } from "./option-keys";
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
	const [timing, setTiming] = useState(false);
	const busy = state.state === "sending";
	// Time limit has no label to answer with: it asks how long first.
	const pick = (option: ReachOption) => {
		if (option.answer === null) setTiming(true);
		else submit(consentAnswer(question, option.answer, false));
	};
	const keys = useOptionKeys({
		count: card.options.length,
		off: busy,
		onSend: (index) => pick(card.options[index]!),
	});
	const Named = card.strong ? TriangleAlert : Pin;

	return (
		<WaitingCard
			label={translate("Access request")}
			icon={ICON}
			title={card.title}
			name={name}
			since={item.started_at}
			onKeyDown={keys.onKeyDown}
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
				{card.options.map((option, index) => {
					const Button = index === 0 ? PrimaryButton : SecondaryButton;
					return (
						<Button
							key={option.answer ?? option.kind}
							busy={busy && index === 0}
							disabled={busy}
							option={keys.keyOf(index)}
							title={option.description}
							onClick={() => pick(option)}
						>
							{option.label}
						</Button>
					);
				})}
			</div>
			<SendNote state={state} name={name} />
			<TimeLimitDialog
				open={timing}
				onOpenChange={setTiming}
				onConfirm={(minutes) => {
					setTiming(false);
					submit(timeLimitAnswer(minutes));
				}}
			/>
		</WaitingCard>
	);
};
