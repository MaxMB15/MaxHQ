// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The PR chips on an agent's screen: one per PR linked to it, its number
// as its forge writes it, "#12" or "!12", colored by the PR's state with a
// dot for its checks, in a strip that scrolls sideways when they don't
// fit. A chip opens the PR's screen, and its arrow opens a sheet that
// opens the PR on its forge, sends the agent a message about it after the
// Auto mode check the composer makes, unlinks it or links another. A
// control that fails says why in a banner.

import { useI18n } from "@maxhq/shared/i18n";

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import type { Agent, PullKey, PullLink } from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import {
	type ChipChecks,
	chipChecks,
	chipLabel,
	type ChipState,
	chipState,
} from "@maxhq/shared/pulls/chip";
import { samePull, shownPulls } from "@maxhq/shared/pulls/links";
import { pullPage } from "@maxhq/shared/forge/forges";
import { termsFor } from "@maxhq/shared/forge/terms";
import { agreeToSend } from "@maxhq/shared/settings/auto-mode";

import type { Screens } from "../../navigation";
import { useServices, useView } from "../../services";
import { color, size, tint } from "../../theme";
import { choose } from "../../ui/choose";
import { ChevronDown, GitPullRequest } from "../../ui/glyphs";
import { notifyError } from "../../ui/notice";
import { askAutoDefault, autoConsent } from "../agent/auto-consent";
import { runControl } from "../agent/more";
import { LinkPullSheet } from "./LinkPullSheet";
import { openOut } from "./look";
import {
	agentDevice,
	agentForge,
	chipActions,
	pullId,
	pullMark,
	pullsTitle,
	pullWords,
} from "./pulls";

/** What a message you chose not to send comes back with: nothing to say. */
const LEFT: ActionResult = { status: "ok", data: { status: "done" } };

// The hues the desktop's chips use, so a PR looks the same everywhere.
const STATE_LOOK: Record<ChipState, { box: string; border: string; text: string }> = {
	open: { box: tint(color.ready, 0.14), border: tint(color.ready, 0.35), text: color.readyText },
	draft: {
		box: tint(color.mutedForeground, 0.14),
		border: tint(color.mutedForeground, 0.35),
		text: color.secondaryForeground,
	},
	merged: { box: tint(color.linked, 0.14), border: tint(color.linked, 0.35), text: color.linked },
	closed: {
		box: tint(color.error, 0.14),
		border: tint(color.error, 0.35),
		text: color.errorText,
	},
	unread: { box: color.secondary, border: color.track, text: color.secondaryForeground },
};

const DOT_LOOK: Record<ChipChecks, string> = {
	passing: color.ready,
	failing: color.error,
	pending: color.busy,
	unknown: color.off,
};

// The chip is 26 tall, and its slop takes a touch to 44.
const SLOP = { top: 9, bottom: 9 };

/** A PR's number, colored by its state when it's linked to the agent, which opens it. */
export const PullButton = ({
	agent,
	pull,
	linked,
}: {
	agent: Agent;
	pull: PullKey;
	/** The link it's for, in a chip whose arrow follows it. */
	linked?: PullLink;
}) => {
	useI18n();
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const device = useView((s) => agentDevice(s.view, agent));
	const link = linked ?? shownPulls(agent).find((one) => samePull(one.key, pull));
	const look = STATE_LOOK[link ? chipState(link) : "unread"];
	const checks = link ? chipChecks(link) : null;
	const { repo, number, host, forge } = pull;
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={link ? chipLabel(link) : termsFor(pull).numbered(number)}
			accessibilityState={{ disabled: !device }}
			disabled={!device}
			hitSlop={SLOP}
			onPress={() =>
				device &&
				navigation.navigate("Pull", {
					device,
					repo,
					number,
					...(host ? { host } : {}),
					...(forge ? { forge } : {}),
				})
			}
			style={({ pressed }) => [
				styles.body,
				{ backgroundColor: look.box, borderColor: look.border },
				linked && styles.joined,
				pressed && styles.pressed,
			]}
		>
			<GitPullRequest size={11} strokeWidth={2.2} color={look.text} />
			<Text style={[styles.number, { color: look.text }]}>{pullMark(pull)}</Text>
			{checks ? <View style={[styles.dot, { backgroundColor: DOT_LOOK[checks] }]} /> : null}
		</Pressable>
	);
};

const PullChip = ({
	agent,
	link,
	onLink,
}: {
	agent: Agent;
	link: PullLink;
	onLink: () => void;
}) => {
	const { t } = useI18n();

	const services = useServices();
	const { source } = services;
	const look = STATE_LOOK[chipState(link)];
	const { repo, number, host, forge } = link.key;
	const shown = pullMark(link.key);
	const words = pullWords(forge);

	const run = (what: string, action: () => Promise<ActionResult>) =>
		void runControl(what, action).then((why) => {
			if (why) notifyError(why);
		});
	// An Auto you didn't pick asks first. An agent that couldn't leave it says why.
	const send = (text: string) =>
		run(t("send the message"), async () => {
			const view = services.view.getState().view;
			const { go, failure } = await agreeToSend(
				agent,
				autoConsent,
				askAutoDefault,
				source,
				view
			);
			if (failure && !go) throw new Error(failure);
			if (failure) console.warn(failure);
			if (!go) return LEFT;
			return source.sendInput(agent.id, { text, attachments: [] }, "queue");
		});
	const menu = () =>
		choose(
			[shown, link.snapshot?.title].filter(Boolean).join(" "),
			chipActions(agent, link).map((action) => {
				switch (action.kind) {
					case "open":
						return {
							label: termsFor(link.key).open,
							pick: () => openOut(pullPage(link.key, link.snapshot)),
						};
					case "prompt":
						return { label: action.prompt.label, pick: () => send(action.prompt.text) };
					case "unlink":
						return {
							label: t("Unlink"),
							pick: () =>
								run(words.unlink(), () =>
									source.unlinkPull(agent.id, repo, number, host)
								),
						};
					case "link":
						return { label: words.link(), pick: onLink };
				}
			})
		);

	const box = { backgroundColor: look.box, borderColor: look.border };
	return (
		<View style={styles.chip}>
			<PullButton agent={agent} pull={link.key} linked={link} />
			<Pressable
				accessibilityRole="button"
				accessibilityLabel={words.more(String(number))}
				hitSlop={{ ...SLOP, right: 4 }}
				onPress={menu}
				style={({ pressed }) => [styles.arrow, box, pressed && styles.pressed]}
			>
				<ChevronDown size={11} strokeWidth={2.4} color={look.text} />
			</Pressable>
		</View>
	);
};

/**
 * The agent's PR chips, or nothing when it has no PR linked. They scroll
 * sideways when they don't fit, so each keeps its sheet.
 */
export const PullChips = ({ agent }: { agent: Agent }) => {
	useI18n();

	const [linking, setLinking] = useState(false);
	const forge = useView((s) => agentForge(s.view, agent));
	const links = shownPulls(agent);
	if (links.length === 0) return null;
	return (
		<>
			<ScrollView
				horizontal
				showsHorizontalScrollIndicator={false}
				accessibilityLabel={pullsTitle(links.map((link) => link.key.forge ?? "github"))}
				contentContainerStyle={styles.strip}
				style={styles.scroll}
			>
				{links.map((link) => (
					<PullChip
						key={pullId(link.key)}
						agent={agent}
						link={link}
						onLink={() => setLinking(true)}
					/>
				))}
			</ScrollView>
			<LinkPullSheet
				agent={agent}
				forge={forge}
				open={linking}
				onClose={() => setLinking(false)}
			/>
		</>
	);
};

const styles = StyleSheet.create({
	scroll: { flexGrow: 0 },
	strip: { gap: 6, paddingHorizontal: 14, paddingVertical: 9 },
	chip: { flexDirection: "row", alignItems: "center" },
	body: {
		height: 26,
		flexDirection: "row",
		alignItems: "center",
		gap: 5,
		paddingHorizontal: 8,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 6,
	},
	joined: {
		paddingRight: 5,
		borderRightWidth: 0,
		borderTopRightRadius: 0,
		borderBottomRightRadius: 0,
	},
	arrow: {
		height: 26,
		justifyContent: "center",
		paddingLeft: 4,
		paddingRight: 7,
		borderWidth: StyleSheet.hairlineWidth,
		borderLeftWidth: 0,
		borderTopRightRadius: 6,
		borderBottomRightRadius: 6,
	},
	number: { fontSize: size.tiny, fontWeight: "600", fontVariant: ["tabular-nums"] },
	dot: { width: 6, height: 6, borderRadius: 3 },
	pressed: { opacity: 0.7 },
});
