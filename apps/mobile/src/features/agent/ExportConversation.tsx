// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Exports an agent's whole conversation as Markdown, as the desktop's More
// menu does. It loads the older pages first, with a line under the header
// while it does, then copies the text or saves it as a file: through the
// share sheet on iOS, where Save to Files is, and into a folder you pick on
// Android, whose share sheet takes no files. A toast says it's done, and a
// banner why it failed.

import { t, useI18n } from "@maxhq/shared/i18n";

import * as Clipboard from "expo-clipboard";
import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { viewNames } from "@maxhq/shared/agent-view/agent-tools";
import type { Agent } from "@maxhq/shared/bindings";
import { exportFileName } from "@maxhq/shared/timeline/export";
import { conversationText } from "@maxhq/shared/timeline/whole";

import { saveAs } from "../../platform/save";
import { useServices } from "../../services";
import { color, size } from "../../theme";
import { Spinner } from "../../ui/Dot";
import { notify, notifyError } from "../../ui/notice";

/** Where the conversation goes: a file, or the clipboard. */
export type ExportTo = "file" | "copy";

// The words of an error something threw.
const said = (error: unknown): string =>
	error instanceof Error && error.message ? error.message : t("It didn't load.");

/**
 * Exports the agent's conversation: `loading` while the older pages load,
 * and `run` to start one. A second run waits for the first.
 */
export const useConversationExport = (
	agent: Pick<Agent, "id" | "title" | "vendor">
): { readonly loading: boolean; readonly run: (to: ExportTo) => void } => {
	const services = useServices();
	const [loading, setLoading] = useState(false);
	const busy = useRef(false);

	const go = async (to: ExportTo) => {
		let text: string;
		setLoading(true);
		try {
			const names = viewNames(services.view.getState().view);
			text = await conversationText(services.source, agent, names);
		} catch (error) {
			notifyError(t("Couldn't export"), said(error));
			return;
		} finally {
			setLoading(false);
		}
		try {
			if (to === "copy") {
				await Clipboard.setStringAsync(text);
				notify(t("Copied as Markdown"), {
					detail: t("The whole conversation is on the clipboard."),
				});
				return;
			}
			const name = exportFileName(agent.title, new Date());
			if (await saveAs(name, "text/markdown", { text }))
				notify(t("Saved as Markdown"), { detail: name });
		} catch (error) {
			notifyError(t("Couldn't export"), said(error));
		}
	};

	const run = (to: ExportTo) => {
		if (busy.current) return;
		busy.current = true;
		void go(to).finally(() => {
			busy.current = false;
		});
	};
	return { loading, run };
};

/** The line under the header while the older pages load. */
export const ExportBar = () => {
	const { t } = useI18n();
	return (
		<View style={styles.bar} accessibilityLiveRegion="polite">
			<Spinner size={11} />
			<Text style={styles.text}>{t("Loading earlier messages")}</Text>
		</View>
	);
};

const styles = StyleSheet.create({
	bar: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingHorizontal: 14,
		paddingVertical: 6,
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: color.border,
	},
	text: { color: color.mutedForeground, fontSize: size.meta },
});
