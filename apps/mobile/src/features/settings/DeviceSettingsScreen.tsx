// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One device's settings, opened from its page, as the desktop's device
// settings show them: the mode and effort new agents start at, where the
// worktrees made for agents go, the files saved around turns, the inbox,
// usage limits, banked resets, what happens when an agent needs access it
// doesn't have or asks you to do something, placement, idle agents,
// memory, pictures and setup-tokens, a Mac's sleep and Cursor usage, an
// Incus host's new workspaces, the skill library, network access with its
// phones, the ACP agents, and what only the Mac changes. Its `maxd` keeps
// them, and a save sends them all. The Mac lets this phone change them only with its switch
// on for the device; without it every control shows but stays off.

import { useI18n } from "@maxhq/shared/i18n";

import { ScrollView, StyleSheet, View } from "react-native";

import { useNow } from "@maxhq/shared/lib/clock";
import { settingsWhy } from "@maxhq/shared/settings/device-settings";
import { linkForDevice } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";

import type { ScreenProps } from "../../navigation";
import { useView } from "../../services";
import { color } from "../../theme";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { Header } from "../../ui/Header";
import { KeyboardScreen } from "../../ui/KeyboardScreen";
import { Muted, type SectionProps } from "../devices/section";
import { takesWork } from "@maxhq/shared/settings/move-limits";

import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { AcpAgents } from "./AcpAgents";
import { ActionsCard } from "./device-actions";
import {
	AccessCard,
	AgentStatusCard,
	IdleCard,
	InboxCard,
	LibraryCard,
	LimitsCard,
	CursorCard,
	GuidanceCard,
	ProjectsCard,
	MemoryCard,
	NewAgentsCard,
	MovesCard,
	OutsideCard,
	PlacementCard,
	ResetNoticeCard,
	SetupTokensCard,
	RepeatAlertsCard,
	SleepCard,
	WorkflowQuietCard,
	WorkspacesCard,
} from "./device-cards";
import { NetworkCard, OnTheMacCard, RememberedCard } from "./device-network";
import { PicturesCard } from "./device-pictures";
import { type CardProps, useDeviceSave } from "./device-parts";
import { AttachmentsCard } from "./device-attachments";
import { PriorityListCard } from "./priority-list";
import { SavedFilesCard } from "./device-saved-files";
import { AgentNotifyCard } from "./agent-notify-card";
import { someCards } from "./device-settings";
import { WorktreesCard } from "./device-worktrees";

const Cards = (section: SectionProps) => {
	const { view, device, name, live } = section;
	const lets = useLetsPhone(device);
	const saver = useDeviceSave(view, device);
	const why = settingsWhy(view, device, name, live);
	const some = someCards(view, device);
	const props: CardProps = { ...section, lets, why, saver };
	return (
		<>
			{lets ? null : <NeedsSwitch />}
			<NewAgentsCard {...props} />
			<GuidanceCard {...props} />
			<ProjectsCard {...props} />
			<WorktreesCard {...props} />
			<SavedFilesCard {...props} />
			<AttachmentsCard {...props} />
			<InboxCard {...props} />
			<AgentStatusCard {...props} />
			<AgentNotifyCard {...props} />
			<RepeatAlertsCard {...props} />
			<WorkflowQuietCard {...props} />
			{some.chatgpt ? <OutsideCard {...props} /> : null}
			<LimitsCard {...props} />
			<PriorityListCard {...props} />
			<ResetNoticeCard {...props} />
			<AccessCard {...props} />
			<ActionsCard {...props} />
			<PlacementCard {...props} />
			<MovesCard {...props} work={takesWork(view, device)} />
			<IdleCard {...props} />
			<MemoryCard {...props} />
			<PicturesCard {...props} />
			<SetupTokensCard {...props} />
			{some.sleep ? <SleepCard {...props} /> : null}
			{some.cursor ? <CursorCard {...props} /> : null}
			{some.workspaces ? <WorkspacesCard {...props} /> : null}
			{some.library ? <LibraryCard {...props} /> : null}
			{some.network ? <NetworkCard {...props} /> : null}
			{some.network ? <RememberedCard {...props} /> : null}
			<AcpAgents {...section} />
			<OnTheMacCard appKeys={some.appKeys} />
		</>
	);
};

export const DeviceSettingsScreen = ({ navigation, route }: ScreenProps<"DeviceSettings">) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const now = useNow(5000);
	const { device } = route.params;
	const link = linkForDevice(view, device);
	const back = { label: t("Back"), onPress: () => navigation.goBack() };
	if (!link) {
		return (
			<View style={styles.screen}>
				<Header title={t("Devices")} back={back} />
				<View style={styles.content}>
					<Muted>{t("This device is gone.")}</Muted>
				</View>
			</View>
		);
	}
	return (
		<KeyboardScreen style={styles.screen}>
			<Header title={link.name} back={back} />
			<ConnectionBanner />
			<ScrollView
				contentContainerStyle={styles.content}
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode="on-drag"
				automaticallyAdjustKeyboardInsets
			>
				<Cards
					device={device}
					name={link.name}
					live={isLive(view, device, now)}
					view={view}
				/>
			</ScrollView>
		</KeyboardScreen>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 14, gap: 14, paddingBottom: 40 },
});
