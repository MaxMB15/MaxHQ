// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A page Settings opens, as the desktop's App group has them: the agent
// list's shelves and snooze options, the composer, the port prompts above
// the conversation, the files a turn edited in it, notifications, the
// prompts' colors and timing, the runs that wait for your review, the
// dispatcher, the agent tools, the agent CLIs, and memory. The agent
// list's, the conversation's, the prompts' and memory's settings stay on
// this phone; Approvals saves on the devices that watch, and the CLIs on
// each device; the others keep where they kept before.

import { useI18n } from "@maxhq/shared/i18n";

import { ScrollView, StyleSheet } from "react-native";

import { PROMPT_PREF_WORDS } from "@maxhq/shared/actions/settings";
import type { DeviceId } from "@maxhq/shared/bindings";
import { CLI_WORDS } from "@maxhq/shared/fleet/clis";
import { RUN_GATE_SETTING_WORDS } from "@maxhq/shared/run-gates/settings";
import { CONVERSATION_LABEL } from "@maxhq/shared/settings/turn-edits";

import type { Screens, ScreenProps } from "../../navigation";
import { PushSection } from "../../push/PushSection";
import { color } from "../../theme";
import { Card, CardRow } from "../../ui/Card";
import { Header } from "../../ui/Header";
import { KeyboardScreen } from "../../ui/KeyboardScreen";
import { Toggle } from "../../ui/Toggle";
import { ConversationSection } from "../agent/ConversationSection";
import { PortPromptsSection } from "../agent/PortPromptsSection";
import { SendSection } from "../agent/SendSection";
import { ClisSection } from "../clis/ClisSection";
import { DispatcherSection } from "../dispatcher/DispatcherSection";
import { keepInboxPrefs, useInboxPrefs } from "../inbox/prefs";
import { AgentToolsPage } from "./AgentTools";
import { ApprovalsSection } from "./ApprovalsSection";
import { LingerSection } from "./LingerSection";
import { PromptsSection } from "./PromptsSection";
import { SnoozeOptions } from "./SnoozeOptions";

export type SettingsPage = Screens["SettingsPage"]["page"];

/** Each page's title, for its header and the row that opens it. */
export const settingsPageTitle = (
	t: ReturnType<typeof useI18n>["t"],
	page: SettingsPage
): string => {
	switch (page) {
		case "agent-list":
			return t("Agent list");
		case "composer":
			return t("Composer");
		case "above-conversation":
			return t("Above the conversation");
		case "in-conversation":
			return t(CONVERSATION_LABEL);
		case "notifications":
			return t("Notifications");
		case "prompts":
			return PROMPT_PREF_WORDS.group;
		case "approvals":
			return RUN_GATE_SETTING_WORDS.group;
		case "dispatcher":
			return t("Dispatcher");
		case "agent-tools":
			return t("Agent tools");
		case "clis":
			return CLI_WORDS.title;
		case "memory":
			return t("Memory");
	}
};

const AgentList = () => {
	const { t } = useI18n();
	const workingShelf = useInboxPrefs((prefs) => prefs.workingShelf);
	return (
		<>
			<Card title={t("Shelves")}>
				<CardRow
					label={t("Working shelf")}
					note={t(
						"Fold busy agents into a Working shelf. They come back to the top when they need you."
					)}
				>
					<Toggle
						label={t("Working shelf")}
						value={workingShelf}
						onChange={(on) => keepInboxPrefs({ workingShelf: on })}
					/>
				</CardRow>
			</Card>
			<SnoozeOptions />
		</>
	);
};

const Body = ({ page, device }: { page: SettingsPage; device?: DeviceId }) => {
	switch (page) {
		case "agent-list":
			return <AgentList />;
		case "composer":
			return <SendSection />;
		case "above-conversation":
			return <PortPromptsSection />;
		case "in-conversation":
			return <ConversationSection />;
		case "notifications":
			return <PushSection />;
		case "prompts":
			return <PromptsSection />;
		case "approvals":
			return <ApprovalsSection />;
		case "dispatcher":
			return <DispatcherSection />;
		case "agent-tools":
			return <AgentToolsPage />;
		case "clis":
			return <ClisSection first={device} />;
		case "memory":
			return <LingerSection />;
	}
};

export const SettingsPageScreen = ({ navigation, route }: ScreenProps<"SettingsPage">) => {
	const { t } = useI18n();
	const { page, device } = route.params;
	return (
		<KeyboardScreen style={styles.screen}>
			<Header
				title={settingsPageTitle(t, page)}
				back={{ label: t("Back"), onPress: () => navigation.goBack() }}
			/>
			<ScrollView
				contentContainerStyle={styles.content}
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode="on-drag"
				automaticallyAdjustKeyboardInsets
			>
				<Body page={page} device={device} />
			</ScrollView>
		</KeyboardScreen>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 14, gap: 14, paddingBottom: 40 },
});
