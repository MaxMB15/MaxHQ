// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Privacy card: whether MaxHQ may count this device, the message a yes
// sends, and the last one that left, word for word. A copy that never
// counts says why, and its switch is off.

import { useServices } from "@/app/services";
import { OutLink } from "@/components/out-link";
import { Switch } from "@/components/ui/switch";
import { noticesOf } from "@/sidebar/notices";
import {
	answerCounting,
	COUNTING_WORDS,
	lastSent,
	PRIVACY_URL,
	useCounting,
	whyOff,
} from "@maxhq/shared/counting/counting";
import { useI18n } from "@maxhq/shared/i18n";

import { Row, Section } from "./controls";

/** A message's own words. */
const MessageText = ({ message }: { message: string }) => (
	<code className="selectable block rounded-[6px] border border-border bg-subpanel px-2 py-1.5 font-mono text-[11px] leading-4 break-all text-foreground">
		{message}
	</code>
);

/** The Privacy card. */
export const PrivacySettings = () => {
	useI18n();
	const services = useServices();
	const counting = useCounting(services.source);
	const off = counting && whyOff(counting);
	return (
		<Section title={COUNTING_WORDS.group}>
			<Row
				title={COUNTING_WORDS.setting}
				sub={
					<>
						{off ?? COUNTING_WORDS.about} {COUNTING_WORDS.never}{" "}
						<OutLink href={PRIVACY_URL}>{COUNTING_WORDS.policy}</OutLink>
					</>
				}
			>
				<Switch
					aria-label={COUNTING_WORDS.setting}
					checked={counting?.allowed === true && off === null}
					disabled={counting === null || off !== null}
					onCheckedChange={(allowed) =>
						void answerCounting(services.source, noticesOf(services), allowed)
					}
				/>
			</Row>
			{counting ? (
				<>
					{off === null ? (
						<Row
							title={COUNTING_WORDS.message}
							sub={<MessageText message={counting.message} />}
						/>
					) : null}
					<Row
						title={COUNTING_WORDS.last}
						sub={
							<>
								{lastSent(counting)}
								{counting.last ? (
									<MessageText message={counting.last.message} />
								) : null}
							</>
						}
					/>
				</>
			) : null}
		</Section>
	);
};
