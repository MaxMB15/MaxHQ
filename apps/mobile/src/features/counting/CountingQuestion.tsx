// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The one question whether MaxHQ may count this phone, a card at the top of
// the agent list, which scrolls with it. Yes and No look the same, and
// closing it is a no. While an agent waits on you it makes way for that.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, View } from "react-native";

import {
	answerCounting,
	COUNTING_WORDS,
	useAsksCounting,
	useCounting,
} from "@maxhq/shared/counting/counting";
import { needsYou } from "@maxhq/shared/view/select";
import type { ViewState } from "@maxhq/shared/view/replica";

import { useServices, useViewKept } from "../../services";
import { BannerCard, BannerText } from "../../ui/BannerCard";
import { Button } from "../../ui/Button";
import { noticesOf } from "../inbox/notices";
import { MessageText, PolicyLink } from "./MessageText";

const Question = () => {
	useI18n();
	const services = useServices();
	const [open, setOpen] = useState(false);
	const message = useCounting(services.source)?.message;
	const answer = (allowed: boolean) => () =>
		void answerCounting(services.source, noticesOf(services), allowed);
	return (
		<View style={styles.place}>
			<BannerCard
				label={COUNTING_WORDS.question}
				title={COUNTING_WORDS.question}
				body={COUNTING_WORDS.why}
				foot={<BannerText>{COUNTING_WORDS.later}</BannerText>}
			>
				<BannerText>{COUNTING_WORDS.never}</BannerText>
				<View style={styles.links}>
					<Button
						label={open ? COUNTING_WORDS.hideMessage : COUNTING_WORDS.showMessage}
						tone="link"
						small
						onPress={() => setOpen((was) => !was)}
					/>
					<PolicyLink />
				</View>
				{open && message !== undefined ? <MessageText message={message} /> : null}
				<View style={styles.answers}>
					<Button label={COUNTING_WORDS.no} grow={1} onPress={answer(false)} />
					<Button label={COUNTING_WORDS.yes} grow={1} onPress={answer(true)} />
				</View>
			</BannerCard>
		</View>
	);
};

const waits = (view: ViewState): boolean => needsYou(view).length > 0;

/** The question, once it's time for it and until it's answered. */
export const CountingQuestion = () => {
	const services = useServices();
	const waiting = useViewKept(waits, Object.is);
	return useAsksCounting(services, waiting) ? <Question /> : null;
};

const styles = StyleSheet.create({
	place: { paddingHorizontal: 4, paddingBottom: 10 },
	links: { flexDirection: "row", flexWrap: "wrap", marginLeft: -12 },
	answers: { flexDirection: "row", gap: 8 },
});
