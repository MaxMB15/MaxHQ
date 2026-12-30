// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The one question whether MaxHQ may count you, at the foot of the sidebar,
// where it covers nothing and waits. Yes and No look the same, and closing
// it is a no. It stays away while a tour runs or something waits on you.

import { X } from "lucide-react";
import { useId } from "react";

import { useServices } from "@/app/services";
import { OutLink } from "@/components/out-link";
import { Button, IconButton } from "@/components/ui/button";
import { noticesOf } from "@/sidebar/notices";
import { useTour } from "@/tour/store";
import {
	answerCounting,
	COUNTING_WORDS,
	PRIVACY_URL,
	useAsksCounting,
	useCounting,
} from "@maxhq/shared/counting/counting";
import { useI18n } from "@maxhq/shared/i18n";

import { ExactMessage } from "./exact-message";

const Question = () => {
	useI18n();
	const services = useServices();
	const title = useId();
	const message = useCounting(services.source)?.message;
	const answer = (allowed: boolean) => () =>
		void answerCounting(services.source, noticesOf(services), allowed);
	return (
		<section
			aria-labelledby={title}
			className="mx-1 mt-1.5 flex max-h-[60%] shrink-0 flex-col gap-2 overflow-y-auto rounded-[9px] border border-track bg-card p-2.5 text-[11.5px] leading-4 text-secondary-foreground"
		>
			<header className="flex items-center justify-between gap-1">
				<h2 id={title} className="text-[12.5px] font-[650] text-foreground-strong">
					{COUNTING_WORDS.question}
				</h2>
				<IconButton
					icon={X}
					label={COUNTING_WORDS.close}
					className="-my-1 -mr-1"
					onClick={answer(false)}
				/>
			</header>
			<p>{COUNTING_WORDS.why}</p>
			<p>{COUNTING_WORDS.never}</p>
			{message === undefined ? null : (
				<ExactMessage message={message}>
					<OutLink href={PRIVACY_URL}>{COUNTING_WORDS.policy}</OutLink>
				</ExactMessage>
			)}
			<div className="flex gap-1.5">
				<Button size="md" className="flex-1" onClick={answer(false)}>
					{COUNTING_WORDS.no}
				</Button>
				<Button size="md" className="flex-1" onClick={answer(true)}>
					{COUNTING_WORDS.yes}
				</Button>
			</div>
			<p className="text-[11px] text-muted-foreground">{COUNTING_WORDS.later}</p>
		</section>
	);
};

/** The question, once it's time for it and until it's answered. */
export const CountingQuestion = () => {
	const services = useServices();
	const touring = useTour((s) => s.run !== null);
	return useAsksCounting(services, touring) ? <Question /> : null;
};
