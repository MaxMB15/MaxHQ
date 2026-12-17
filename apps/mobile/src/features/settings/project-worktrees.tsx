// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a project's new worktrees get on a device, as the desktop's card for
// it: the kinds of file that git ignores and come along anyway, whether
// those also go to another device with an agent that moves there, and a
// command that runs in each first. The command runs as you, so a device
// takes a change only from a phone it lets do everything.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, View } from "react-native";

import type { DeviceId, ProjectId, Timestamp } from "@maxhq/shared/bindings";
import { useProjectWorktrees } from "@maxhq/shared/settings/use-worktrees";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";

import { useServices } from "../../services";
import { font, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { CardBody, Muted, NoteLine } from "../devices/section";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { SwitchRow } from "./device-parts";
import { Box, Setting } from "./project-fields";

/** The card for one device, or nothing when the project's folder there isn't a git checkout. */
export const ProjectWorktrees = ({
	project,
	device,
	view,
	now,
}: {
	project: ProjectId;
	device: DeviceId;
	view: ViewState;
	now: Timestamp;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const name = deviceName(view, device);
	const live = isLive(view, device, now);
	const lets = useLetsPhone(device);
	const form = useProjectWorktrees(source, view, project, device);
	if (!form.shows) return null;
	const { draft, set } = form;
	const off = !live || !form.knows || !lets;
	const projectName = view.tables.project.get(project)?.name ?? project;
	return (
		<Card
			title={t("Worktrees on {{name}}", { name })}
			note={live ? t("Kept on the device") : t("Connect to {{name}} to change it", { name })}
			label={t("{{projectName}} worktrees on {{name}}", { projectName, name })}
		>
			{form.knows ? null : (
				<CardBody>
					<Muted>
						{t("{{name}}'s maxd is too old for these. Update it first.", { name })}
					</Muted>
				</CardBody>
			)}
			<Setting
				label={t("Ignored files that come along")}
				note={t(
					"A new worktree has the files git tracks. These kinds of file that git ignores are copied in too, one on each line. * stands for anything, so *.pem is any file that ends that way. A line with a / is a path from the top of the repository. Empty copies none."
				)}
			>
				<Box
					accessibilityLabel={t("Ignored files that come along")}
					value={draft.copy}
					onChangeText={(copy) => set({ copy })}
					multiline
					textAlignVertical="top"
					editable={!off}
					style={styles.lines}
				/>
			</Setting>
			{form.moves ? (
				<SwitchRow
					label={t("Take them along when an agent moves")}
					sub={t(
						"When an agent moves to another of your devices and its work goes along, these files do too, into its new worktree. They often hold keys and passwords, which are then on both devices. Off unless you turn it on."
					)}
					value={draft.move}
					off={off}
					onChange={(move) => set({ move })}
				/>
			) : null}
			<Setting
				label={t("Setup command")}
				note={t(
					"Runs once at the top of each new worktree, before its agent starts. It runs as you, outside the agent's sandbox. If it fails, the agent starts anyway and its conversation says so."
				)}
			>
				<Box
					accessibilityLabel={t("Setup command")}
					value={draft.setup}
					onChangeText={(setup) => set({ setup })}
					placeholder={t("Such as pnpm install")}
					editable={!off}
					style={styles.mono}
				/>
			</Setting>
			<CardBody>
				<View style={styles.save}>
					<View style={styles.grow}>
						<NoteLine note={form.note} />
					</View>
					<Button
						label={t("Reset to default")}
						small
						disabled={off || !form.resets}
						onPress={form.reset}
					/>
					<Button
						label={t("Save")}
						tone="primary"
						small
						disabled={off || !form.changed || form.busy}
						onPress={() => void form.save()}
					/>
				</View>
				{lets ? null : <NeedsSwitch />}
			</CardBody>
		</Card>
	);
};

const styles = StyleSheet.create({
	mono: { fontFamily: font.mono, fontSize: size.meta },
	lines: { minHeight: 96, fontFamily: font.mono, fontSize: size.meta, lineHeight: 18 },
	save: { flexDirection: "row", alignItems: "center", gap: 8 },
	grow: { flex: 1 },
});
