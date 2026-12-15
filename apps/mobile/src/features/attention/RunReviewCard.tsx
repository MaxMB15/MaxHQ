// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A run you answered, as a card in the inbox in its gate's place: who
// answered, how, from where and when, and the run's jobs as they move,
// until a while after the run ends, as the watching device's settings say.

import { useI18n } from "@maxhq/shared/i18n";

import { Linking, StyleSheet, Text, View } from "react-native";

import type { RunReview, RunState } from "@maxhq/shared/bindings";
import { runReviewCard } from "@maxhq/shared/run-gates/answer";
import type { ViewState } from "@maxhq/shared/view/replica";

import { color, radius, size } from "../../theme";
import { Button } from "../../ui/Button";
import {
	CircleCheck,
	CircleDashed,
	CircleDot,
	CircleStop,
	CircleX,
	ExternalLink,
	UserCheck,
} from "../../ui/glyphs";

/** The mark of a run's or a job's state. */
const Mark = ({ state, glyph = 14 }: { state: RunState | null; glyph?: number }) => {
	switch (state) {
		case "succeeded":
			return <CircleCheck size={glyph} color={color.ready} />;
		case "failed":
			return <CircleX size={glyph} color={color.errorText} />;
		case "canceled":
		case "skipped":
			return <CircleStop size={glyph} color={color.mutedForeground} />;
		case "running":
			return <CircleDot size={glyph} color={color.busy} />;
		case "waiting":
			return <UserCheck size={glyph} color={color.connectingText} />;
		default:
			return <CircleDashed size={glyph} color={color.mutedForeground} />;
	}
};

export const RunReviewCard = ({
	review,
	view,
	now,
}: {
	review: RunReview;
	view: ViewState;
	now: number;
}) => {
	const { t } = useI18n();
	const card = runReviewCard(view, review, now);
	return (
		<View
			style={styles.card}
			accessibilityLabel={t("Run you answered: {{title}}", { title: card.title })}
		>
			<View style={styles.head}>
				<Mark state={card.state} glyph={16} />
				<Text style={styles.title} numberOfLines={2}>
					{card.title}
				</Text>
			</View>
			<Text style={styles.where} numberOfLines={2}>
				{card.place}
			</Text>
			<Text style={styles.answered}>{card.answered}</Text>
			<Text style={styles.progress}>{card.progress}</Text>
			{card.jobs.length > 0 ? (
				<View style={styles.jobs}>
					{card.jobs.map((job, index) => (
						// Jobs can share a name, as a matrix's do.
						<View key={`${job.name}-${index}`} style={styles.job}>
							<Mark state={job.state} glyph={12} />
							<Text style={styles.jobName} numberOfLines={1}>
								{job.name}
							</Text>
						</View>
					))}
					{card.moreJobs > 0 ? (
						<Text style={styles.more}>
							{t("+{{count, number}} more", { count: card.moreJobs })}
						</Text>
					) : null}
				</View>
			) : null}
			<View style={styles.buttons}>
				<Button
					label={t("Open on GitHub")}
					small
					icon={<ExternalLink size={14} strokeWidth={2} color={color.foreground} />}
					onPress={() => {
						Linking.openURL(card.url).catch(() => {});
					}}
				/>
			</View>
		</View>
	);
};

const styles = StyleSheet.create({
	card: {
		gap: 6,
		marginBottom: 12,
		padding: 10,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	head: { flexDirection: "row", alignItems: "center", gap: 8 },
	title: {
		flex: 1,
		minWidth: 0,
		color: color.foregroundStrong,
		fontSize: size.body,
		fontWeight: "600",
	},
	where: { color: color.secondaryForeground, fontSize: size.meta },
	answered: { color: color.foreground, fontSize: size.meta },
	progress: { color: color.foregroundStrong, fontSize: size.meta, fontWeight: "500" },
	jobs: { gap: 3 },
	job: { flexDirection: "row", alignItems: "center", gap: 6 },
	jobName: { flex: 1, minWidth: 0, color: color.secondaryForeground, fontSize: size.meta },
	more: { color: color.mutedForeground, fontSize: size.tiny },
	buttons: { flexDirection: "row", gap: 8 },
});
