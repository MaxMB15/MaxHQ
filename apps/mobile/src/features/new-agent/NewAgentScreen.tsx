// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The New agent sheet, as the desktop's form: where it runs, which login and
// model, its effort and the mode it starts in, its branch in a container, a
// git worktree of its own for one in a folder, and an optional title and
// first message. It opens from the inbox's More menu, or from a project's
// Plus with that project picked. Until you pick where it runs, it reads each
// candidate's load every 5 seconds and puts the agent on the freest. For a
// repository no device has yet it clones one from its address first, and
// carries on in that. What you leave open starts from the last agent you
// started there, and what you typed waits as a draft when you close the
// sheet. Starting needs the Mac's switch for this phone on the device, so
// Start stays in view, off, until the Mac turns it on. Once maxd says the
// agent started, its screen takes the sheet's place.

import { useI18n } from "@maxhq/shared/i18n";

import { ScrollView, StyleSheet, Text } from "react-native";

import { canClone } from "@maxhq/shared/clone/clone-form";
import { useCloneForm } from "@maxhq/shared/clone/use-clone-form";
import { inContainer } from "@maxhq/shared/new-agent/spec";
import { useNewAgentForm } from "@maxhq/shared/new-agent/use-form";
import { agreeOnMode } from "@maxhq/shared/settings/auto-mode";

import type { ScreenProps } from "../../navigation";
import { useServices, useView } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { agrees } from "../../ui/choose";
import { Header } from "../../ui/Header";
import { KeyboardScreen } from "../../ui/KeyboardScreen";
import { notifyError } from "../../ui/notice";
import { askAutoDefault, autoConsent } from "../agent/auto-consent";
import { CloneBanner } from "../agent/CloneBanner";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { AgentPickers } from "../tasks/AgentPickers";
import { Hint, Part, TextField } from "../tasks/fields";
import { Picker } from "../tasks/Picker";
import { BranchField } from "./BranchField";
import { CloneFields } from "./CloneFields";
import { lastStarts, newAgentDrafts, worktreeTrustOf } from "./kept";
import { WorktreeFields } from "./WorktreeFields";

export const NewAgentScreen = ({ navigation, route }: ScreenProps<"NewAgent">) => {
	const { t } = useI18n();

	const services = useServices();
	const { source } = services;
	const view = useView((s) => s.view);
	const {
		now,
		choices,
		resolved: r,
		pick,
		placeNote,
		modeNote,
		efforts,
		effort,
		at,
		folder,
		tree,
		ready,
		busy,
		status,
		failed,
		changed,
		clear,
		start: startAgent,
	} = useNewAgentForm({
		source,
		view,
		project: route.params?.project ?? null,
		drafts: newAgentDrafts,
		starts: lastStarts,
	});
	const clone = useCloneForm({
		source,
		view,
		onCloning: ({ id, project }) => pick({ place: "project", project, workspace: id }),
	});
	const device = clone.open ? clone.device : r.device;
	const allowed = useLetsPhone(device);
	const said = clone.open
		? { text: clone.status, failed: clone.failed }
		: { text: status, failed };

	const start = async () => {
		if (!allowed) return;
		const agent = await startAgent({
			agree: (mode, device) =>
				agreeOnMode(mode, autoConsent, askAutoDefault, {
					source,
					view: services.view.getState().view,
					device,
					agent: null,
				}),
			trustOf: worktreeTrustOf,
			ask: agrees,
			missed: notifyError,
		});
		if (agent !== null) navigation.replace("Agent", { agent });
	};

	return (
		<KeyboardScreen style={styles.screen}>
			<Header
				title={t("New agent")}
				sheet
				back={{ label: t("Cancel"), onPress: () => navigation.goBack(), close: true }}
			/>
			<ScrollView
				contentContainerStyle={styles.content}
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode="interactive"
				automaticallyAdjustKeyboardInsets
			>
				<Hint>{t("MaxHQ starts it and holds it, and its screen opens once it's up.")}</Hint>

				<Part label={t("New agent")}>
					<AgentPickers
						view={view}
						choices={choices}
						resolved={r}
						now={now}
						onPick={pick}
						clone={clone.open || canClone(view) ? clone : undefined}
					>
						<CloneFields
							form={clone}
							onUse={(workspace) => {
								const { project } = view.tables.workspace.get(workspace) ?? {};
								clone.show(false);
								pick({ place: "project", project: project ?? null, workspace });
							}}
						/>
					</AgentPickers>
					{clone.open ? null : (
						<>
							{placeNote ? <Hint>{placeNote}</Hint> : null}
							{modeNote ? <Hint>{modeNote}</Hint> : null}
							{efforts.length > 0 ? (
								<Picker
									label={t("Effort")}
									value={effort}
									options={efforts}
									onChange={(effort) => pick({ effort })}
								/>
							) : null}
							{r.project && r.workspace && inContainer(r.workspace) ? (
								<BranchField
									project={r.project}
									workspace={r.workspace.id}
									value={choices.branch}
									onChange={(branch) => pick({ branch })}
								/>
							) : null}
						</>
					)}
				</Part>

				{clone.open ? null : (
					<>
						{r.workspace ? <CloneBanner workspace={r.workspace.id} /> : null}
						{at && tree.kind !== "none" ? (
							<WorktreeFields
								at={at}
								workspace={folder}
								look={tree}
								choices={choices}
								onPick={pick}
							/>
						) : null}

						<Part label={t("Message")}>
							<TextField
								label={t("Title")}
								value={choices.title}
								onChange={(title) => pick({ title })}
								placeholder={t(
									"Optional. Otherwise the CLI or the first message names it"
								)}
							/>
							<TextField
								label={t("First message")}
								value={choices.first}
								onChange={(first) => pick({ first })}
								placeholder={t("Optional. What should it work on?")}
								lines={4}
							/>
						</Part>
					</>
				)}

				{said.text ? (
					<Text
						style={[styles.status, said.failed && styles.failed]}
						accessibilityRole={said.failed ? "alert" : undefined}
						accessibilityLiveRegion="polite"
					>
						{said.text}
					</Text>
				) : null}
				{clone.open ? (
					<Button
						label={clone.busy ? t("Starting") : t("Clone")}
						tone="primary"
						disabled={!clone.ready || !allowed}
						onPress={() => void clone.clone()}
					/>
				) : (
					<Button
						label={busy ? t("Starting") : t("Start agent")}
						tone="primary"
						disabled={!ready || !allowed}
						onPress={() => void start()}
					/>
				)}
				{device !== null && !allowed ? <NeedsSwitch /> : null}
				{changed && !clone.open ? (
					<Button label={t("Clear")} tone="link" disabled={busy} onPress={clear} />
				) : null}
			</ScrollView>
		</KeyboardScreen>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 14, gap: 14, paddingBottom: 40 },
	status: { color: color.mutedForeground, fontSize: size.small },
	failed: { color: color.errorText },
});
