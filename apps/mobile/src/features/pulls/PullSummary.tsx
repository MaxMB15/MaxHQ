// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A PR's Summary tab, as on the desktop: its description, how its checks
// stand, each reviewer's latest verdict, whether it merges cleanly, and
// Merge and Approve as you, through your sign-in on the PR's forge: your
// GitHub sign-in, or a device's sign-in to the merge request's GitLab host.
// Each action is disabled with its reason on a line under the buttons, and
// the merge method is picked from a sheet. Merge always asks first, since a
// phone gets more stray taps than a mouse and a merge can't be undone, and
// it names a check that failed or a reviewer who asked for changes. While
// only checks stand in the way it has the forge merge these commits once
// they pass, which you can turn off, so that doesn't ask, and neither does
// Approve. With no sign-in, with the device holding it offline, or with a
// GitLab sign-in that only reads, the two become one button that opens the
// PR on its forge.

import { useI18n } from "@maxhq/shared/i18n";

import { type ReactElement, type ReactNode, useState } from "react";
import { type RefreshControlProps, ScrollView, StyleSheet, Text, View } from "react-native";

import type { MergeMethod, PullDetail, PullReview } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	approvePull,
	approveUnavailableReason,
	mergePull,
	setAutoMerge,
} from "@maxhq/shared/pulls/act";
import { checksLine, mergeOffer, mergeQuestion } from "@maxhq/shared/pulls/concerns";
import { pullSignIn } from "@maxhq/shared/pulls/devices";
import {
	allowedMergeMethods,
	MERGE_METHODS,
	mergeUnavailableReason,
} from "@maxhq/shared/pulls/merge";
import { latestVerdicts, mergeability, VERDICT } from "@maxhq/shared/pulls/review";
import { autoMergeNow, forTheseCommits } from "@maxhq/shared/pulls/waits";
import { pullPage } from "@maxhq/shared/forge/forges";
import { termsFor } from "@maxhq/shared/forge/terms";

import { useSteadyView } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { choose, confirm } from "../../ui/choose";
import { ChevronDown } from "../../ui/glyphs";
import { MarkdownText } from "../../ui/MarkdownText";
import { usePullAct } from "./act";
import { ActedNote, ChecksMark, openOut } from "./look";

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
	<View style={styles.section} accessibilityLabel={title}>
		<Text style={styles.heading} accessibilityRole="header">
			{title}
		</Text>
		{children}
	</View>
);

const VERDICT_TEXT: Record<PullReview["verdict"], string> = {
	approved: color.readyText,
	changes_requested: color.busyText,
	commented: color.mutedForeground,
	dismissed: color.mutedForeground,
};

const Reviews = ({ reviews }: { reviews: readonly PullReview[] }) => {
	const { t } = useI18n();

	const shown = latestVerdicts(reviews);
	if (shown.length === 0) return <Text style={styles.quiet}>{t("No reviews yet")}</Text>;
	return (
		<View style={styles.reviews}>
			{shown.map((review) => (
				<View key={review.author} style={styles.review}>
					<Text style={styles.reviewer} numberOfLines={1}>
						{review.author}
					</Text>
					<Text style={[styles.verdict, { color: VERDICT_TEXT[review.verdict] }]}>
						{VERDICT[review.verdict]}
					</Text>
				</View>
			))}
		</View>
	);
};

const Actions = ({ pr }: { pr: PullDetail }) => {
	const { t } = useI18n();

	const view = useSteadyView();
	const now = useNow(5000);
	const signIn = pullSignIn(view, now, pr.summary.key);
	const { note, busy, act } = usePullAct<"merge" | "approve" | "wait">();
	const [picked, setPicked] = useState<MergeMethod | null>(null);

	const methods = allowedMergeMethods(pr);
	const method = picked && methods.includes(picked) ? picked : methods[0];
	const mergeWhy = mergeUnavailableReason(pr, signIn);
	const approveWhy = approveUnavailableReason(pr, signIn);
	const at = { key: pr.summary.key, headSha: pr.summary.pull.head_sha };

	const offer = mergeOffer(pr);
	const auto = autoMergeNow(view, pr, now);
	const waits = offer.kind === "wait";

	const mergeNow = () => {
		if (!method) return;
		const question = mergeQuestion(pr, method);
		confirm(
			question,
			question.action,
			() =>
				void act(
					"merge",
					(source, view, now) => mergePull(source, view, now, at, method),
					"merge"
				)
		);
	};
	const setWaiting = (to: MergeMethod | null) =>
		void act("wait", (source, view, now) => setAutoMerge(source, view, now, at, to));
	const merge = () => (waits && method ? setWaiting(method) : mergeNow());
	const approve = () =>
		void act("approve", (source, view, now) => approvePull(source, view, now, at), "approve");
	const pickMethod = () =>
		choose(
			t("Merge method"),
			[
				...methods.map((one) => ({
					label: MERGE_METHODS[one].title,
					disabled: one === method,
					pick: () => setPicked(one),
				})),
				...(waits ? [{ label: t("Merge now instead…"), pick: mergeNow }] : []),
			],
			method ? MERGE_METHODS[method].description : undefined
		);

	// A sign-in that only reads hides Merge and Approve, as no sign-in does.
	if (signIn.state !== "ready") {
		return (
			<View style={styles.actions}>
				<View style={styles.row}>
					<Button
						label={termsFor(pr.summary.key).open}
						onPress={() => openOut(pullPage(pr.summary.key, pr.summary.pull))}
					/>
				</View>
				{mergeWhy ? <Text style={styles.why}>{mergeWhy}</Text> : null}
			</View>
		);
	}

	const reasons = [...new Set([mergeWhy, approveWhy].filter((why) => why !== null))];
	return (
		<View style={styles.actions}>
			{auto.on !== null ? (
				<View style={styles.auto}>
					<Text style={styles.autoText}>
						{t("Auto-merge")}: {auto.on}
						{auto.these ? ` ${forTheseCommits(pr.summary.key)}` : ""}
					</Text>
					<Button
						small
						label={t("Turn off")}
						disabled={busy !== null}
						onPress={() => setWaiting(null)}
					/>
				</View>
			) : null}
			{auto.note !== null ? (
				<Text style={[styles.note, styles.stopped]} accessibilityLiveRegion="polite">
					{auto.note}
				</Text>
			) : null}
			<View style={styles.row}>
				<Button
					whole
					label={
						busy === "merge"
							? t("Merging")
							: waits
								? t("Merge these commits when checks pass")
								: method
									? MERGE_METHODS[method].title
									: t("Merge")
					}
					tone={offer.kind === "ask" || auto.on !== null ? "secondary" : "primary"}
					grow={1}
					disabled={mergeWhy !== null || busy !== null || !method}
					onPress={merge}
				/>
			</View>
			<View style={styles.row}>
				<Button
					label={t("Merge method")}
					icon={<ChevronDown size={15} strokeWidth={2.4} color={color.foreground} />}
					grow={1}
					disabled={mergeWhy !== null || busy !== null}
					onPress={pickMethod}
				/>
				<Button
					label={busy === "approve" ? t("Approving") : t("Approve")}
					grow={1}
					disabled={approveWhy !== null || busy !== null}
					onPress={approve}
				/>
			</View>
			{waits && mergeWhy === null ? (
				<Text style={styles.why}>{forTheseCommits(pr.summary.key)}</Text>
			) : null}
			{offer.kind === "ask" && offer.cantWait !== null && mergeWhy === null ? (
				<Text style={styles.why}>{offer.cantWait}</Text>
			) : null}
			{reasons.map((why) => (
				<Text key={why} style={styles.why}>
					{why}
				</Text>
			))}
			<ActedNote note={note} />
		</View>
	);
};

/** The Summary tab of `pr`, with `refresh` to read it again. */
export const PullSummaryTab = ({
	pr,
	refresh,
}: {
	pr: PullDetail;
	refresh: ReactElement<RefreshControlProps>;
}) => {
	const { t } = useI18n();

	const mergeWords = mergeability(pr);
	return (
		<ScrollView contentContainerStyle={styles.content} refreshControl={refresh}>
			{pr.body?.trim() ? (
				<MarkdownText text={pr.body} />
			) : (
				<Text style={styles.quiet}>{t("No description.")}</Text>
			)}
			<Section title={t("Checks")}>
				<View style={styles.checks}>
					<ChecksMark state={pr.summary.pull.checks} />
					<Text style={styles.checksText}>{checksLine(pr)}</Text>
				</View>
			</Section>
			<Section title={t("Reviews")}>
				<Reviews reviews={pr.reviews} />
			</Section>
			{mergeWords ? (
				<Section title={t("Merging", { context: "section" })}>
					<Text
						style={[
							styles.quiet,
							pr.summary.pull.mergeable === "conflicting" && styles.error,
						]}
					>
						{mergeWords}
					</Text>
				</Section>
			) : null}
			<Actions pr={pr} />
		</ScrollView>
	);
};

const styles = StyleSheet.create({
	content: { gap: 18, padding: 14, paddingBottom: 40 },
	section: { gap: 6 },
	heading: { color: color.secondaryForeground, fontSize: size.tiny, fontWeight: "600" },
	quiet: { color: color.mutedForeground, fontSize: size.small },
	error: { color: color.errorText },
	checks: { flexDirection: "row", alignItems: "center", gap: 6 },
	checksText: { flexShrink: 1, color: color.foreground, fontSize: size.small },
	reviews: { gap: 4 },
	review: { flexDirection: "row", alignItems: "center", gap: 8 },
	reviewer: { flexShrink: 1, color: color.foreground, fontSize: size.small },
	verdict: { fontSize: size.small },
	actions: { gap: 8 },
	row: { flexDirection: "row", gap: 8 },
	why: { color: color.mutedForeground, fontSize: size.tiny },
	note: { fontSize: size.small },
	stopped: { color: color.busyText },
	auto: { flexDirection: "row", alignItems: "center", gap: 10 },
	autoText: { flex: 1, color: color.foreground, fontSize: size.small },
});
