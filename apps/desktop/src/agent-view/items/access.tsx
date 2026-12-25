// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card an agent's call opens when it needs access its Agent access
// doesn't give, such as a test device or starting an agent: what it wants,
// why it asks, what could go wrong, and Allow once, Time limit, Always and
// Deny, each with what it does. Time limit asks how long first.

import { useI18n } from "@maxhq/shared/i18n";

import { ShieldAlert } from "lucide-react";
import { Fragment, useCallback, useState } from "react";

import type { AccessAsk, AttentionAnswer } from "@maxhq/shared/bindings";
import { accessCard, type AccessOption } from "@maxhq/shared/agent-access/access-card";
import { timeLimitAnswer } from "@maxhq/shared/agent-access/time-limit";
import { useSend } from "@maxhq/shared/agent-view/answer";
import { rowName, useRow } from "@maxhq/shared/agent-view/context";
import { ConsentFacts } from "@/components/consent-facts";

import { PrimaryButton, SecondaryButton, SendNote, WaitingCard } from "./card";
import { TimeLimitDialog } from "./time-limit-dialog";
import { useOptionKeys } from "./option-keys";
import type { ItemOf } from "./types";

const ICON = <ShieldAlert size={15} strokeWidth={1.9} aria-hidden />;

/** An open question that asks for access an agent's grant doesn't give. */
export const AccessCard = ({ item, ask }: { item: ItemOf<"question">; ask: AccessAsk }) => {
	const { t } = useI18n();
	const card = accessCard(ask);
	const { answer } = useRow();
	const name = rowName(useRow());
	const send = useCallback(
		(a: AttentionAnswer) => answer(item.attention, a),
		[answer, item.attention]
	);
	const [state, submit] = useSend(send);
	const [timing, setTiming] = useState(false);
	const busy = state.state === "sending";
	const pick = (option: AccessOption) => {
		if (option.answer === null) setTiming(true);
		else submit(option.answer);
	};
	const keys = useOptionKeys({
		count: card.options.length,
		off: busy,
		onSend: (index) => pick(card.options[index]!),
	});

	return (
		<WaitingCard
			label={t("Access request")}
			icon={ICON}
			title={card.title}
			name={name}
			since={item.started_at}
			onKeyDown={keys.onKeyDown}
		>
			<div className="flex flex-col gap-2.5">
				<p className="text-[13px] font-[600] text-foreground select-text">{card.what}</p>
				<p className="text-[12px] text-muted-foreground select-text">{card.why}</p>
				<p className="text-[12.5px] leading-normal text-foreground select-text">
					{card.risk}
				</p>
				<ConsentFacts facts={card.facts} />
			</div>
			<div className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1.5">
				{card.options.map((option, index) => {
					const Button = index === 0 ? PrimaryButton : SecondaryButton;
					return (
						<Fragment key={option.kind}>
							<Button
								busy={busy && index === 0}
								disabled={busy}
								option={keys.keyOf(index)}
								title={option.description}
								onClick={() => pick(option)}
							>
								{option.label}
							</Button>
							<span className="text-[11.5px] text-muted-foreground">
								{option.description}
							</span>
						</Fragment>
					);
				})}
			</div>
			<SendNote state={state} name={name} />
			<TimeLimitDialog
				open={timing}
				onOpenChange={setTiming}
				what={card.what}
				onConfirm={(minutes) => {
					setTiming(false);
					submit(timeLimitAnswer(minutes));
				}}
			/>
		</WaitingCard>
	);
};
