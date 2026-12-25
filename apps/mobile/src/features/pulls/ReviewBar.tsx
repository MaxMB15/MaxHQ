// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bar under an open PR where you say what you think of it, as on the
// desktop: a comment, an approval or a request for changes, under your
// name. A comment goes in the conversation. Comments on lines are written
// on the desktop, which sends them with its own review. The bar shows only
// while your sign-in can act, which the Summary tab says otherwise.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { PullDetail, ReviewAsk } from "@maxhq/shared/bindings";
import { termsFor } from "@maxhq/shared/forge/terms";
import { commentOnPull, reviewPull } from "@maxhq/shared/pulls/act";
import { REVIEW_ASKS, reviewBlocked } from "@maxhq/shared/pulls/review";
import { notesKey, useWritten } from "@maxhq/shared/pulls/written";

import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { usePullAct } from "./act";
import { ActedNote } from "./look";
import { Tabs } from "./Tabs";
import { WriteSheet } from "./WriteSheet";

export const ReviewBar = ({ pr, login }: { pr: PullDetail; login: string }) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const { key, pull } = pr.summary;
	const [open, setOpen] = useState(false);
	const [verdict, setVerdict] = useState<ReviewAsk>("comment");
	const [text] = useWritten(notesKey(key));
	const { note, busy, act } = usePullAct<"send">();
	const blocked = reviewBlocked(pr, login, verdict);
	const at = { key, headSha: pull.head_sha };
	const send = (body: string) =>
		verdict === "comment"
			? act(
					"send",
					(source, view, now) => commentOnPull(source, view, now, at, null, body),
					"comment"
				)
			: act(
					"send",
					(source, view, now) =>
						reviewPull(source, view, now, at, { verdict, body, lines: [] }),
					"review"
				);
	return (
		<View style={[styles.bar, { paddingBottom: insets.bottom + 8 }]}>
			{open ? null : <ActedNote note={note} />}
			<Button
				label={text.trim() === "" ? t("Comment or review") : t("Finish the review")}
				onPress={() => setOpen(true)}
			/>
			<WriteSheet
				open={open}
				title={t("Your review")}
				hint={t("What do you think of it? In Markdown")}
				textKey={notesKey(key)}
				busy={busy !== null}
				blocked={blocked !== null}
				note={note}
				needsText={verdict !== "approve"}
				onSend={send}
				onClose={() => setOpen(false)}
			>
				<Tabs tabs={REVIEW_ASKS} value={verdict} onChange={setVerdict} />
				<Text style={styles.quiet}>
					{blocked ??
						t("Goes out under your name on {{forge}}.", { forge: termsFor(key).name })}
				</Text>
			</WriteSheet>
		</View>
	);
};

const styles = StyleSheet.create({
	bar: {
		gap: 8,
		paddingHorizontal: 14,
		paddingTop: 8,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: color.border,
		backgroundColor: color.background,
	},
	quiet: { color: color.mutedForeground, fontSize: size.tiny },
});
