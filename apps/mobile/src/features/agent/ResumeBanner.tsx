// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Over the composer once an agent MaxHQ holds has stopped, as the desktop
// has it: you stopped it, it kept making no progress, or its CLI exited.
// Resume starts it again on the same conversation, and so does sending it
// a message. A local ACP agent that needs a sign-in gets the sign-in card
// instead: the ways it says it signs in, its command to copy for a terminal
// on its device, which a toast says is copied, and Try again.

import { useI18n } from "@maxhq/shared/i18n";

import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { StyleSheet, Text } from "react-native";

import { failureOf, type SendState } from "@maxhq/shared/agent-view/answer";
import { resumeWording, showsResume } from "@maxhq/shared/agent-view/resume";
import type { Account, Agent } from "@maxhq/shared/bindings";
import { agentOfAccount, signInCommand } from "@maxhq/shared/settings/acp-agents";
import { deviceName } from "@maxhq/shared/view/select";

import { useServices, useView } from "../../services";
import { color, font, size } from "../../theme";
import { BannerBar, BannerCard, BannerText } from "../../ui/BannerCard";
import { Button } from "../../ui/Button";
import { notify, notifyError } from "../../ui/notice";

export const ResumeBanner = ({ agent }: { agent: Agent }) => {
	const account = useView((s) =>
		agent.account ? s.view.tables.account.get(agent.account) : undefined
	);
	// One that moved away has the moved banner instead.
	if (agent.moved?.to || !showsResume(agent, account)) return null;
	return <StoppedBanner agent={agent} account={account} />;
};

/** The banner while it shows. It goes once the agent runs, so the next stop starts with a fresh Resume. */
const StoppedBanner = ({ agent, account }: { agent: Agent; account: Account | undefined }) => {
	const { t } = useI18n();

	const { source } = useServices();
	const [state, setState] = useState<SendState>({ state: "idle" });
	const definition = useView((s) => (account ? agentOfAccount(s.view, account) : undefined));
	const where = useView((s) => (account ? deviceName(s.view, account.device) : ""));
	const { signIn, title, body, methods } = resumeWording(agent, account, where);
	const command = signIn && definition ? signInCommand(definition) : null;

	const resume = () => {
		setState({ state: "sending" });
		source.continueHere(agent.id).then(
			(result) => {
				const failure = failureOf(result);
				setState(failure ? { state: "failed", message: failure } : { state: "sent" });
			},
			(error: unknown) =>
				setState({
					state: "failed",
					message:
						error instanceof Error && error.message
							? error.message
							: t("Couldn't resume the agent."),
				})
		);
	};
	const copy = (text: string) =>
		void Clipboard.setStringAsync(text).then(
			() => notify(t("Copied"), { detail: text }),
			() => notifyError(t("Couldn't copy"))
		);

	return (
		<BannerBar>
			<BannerCard
				label={signIn ? t("Agent needs a sign-in") : t("Agent stopped")}
				title={title}
				body={body}
				failure={state.state === "failed" ? state.message : null}
				actions={
					<>
						{command ? (
							<Button label={t("Copy command")} small onPress={() => copy(command)} />
						) : null}
						<Button
							label={signIn ? t("Try again") : t("Resume")}
							tone="primary"
							small
							disabled={state.state === "sending" || state.state === "sent"}
							onPress={resume}
						/>
					</>
				}
			>
				{methods.map((method) => (
					<BannerText key={method.id}>
						<Text style={styles.method}>{method.name}</Text>
						{method.description ? `: ${method.description}` : null}
					</BannerText>
				))}
				{command ? (
					<Text selectable style={styles.code}>
						{command}
					</Text>
				) : null}
			</BannerCard>
		</BannerBar>
	);
};

const styles = StyleSheet.create({
	method: { color: color.secondaryForeground, fontWeight: "500" },
	code: { fontFamily: font.mono, fontSize: size.tiny, color: color.terminal },
});
