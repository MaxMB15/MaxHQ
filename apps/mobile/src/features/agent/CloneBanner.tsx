// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Over the composer while an agent's folder is still cloning, with how far
// git has got and Stop, or once the clone failed or was stopped, with what to
// do about it, Remove and Retry, as the desktop has it. Agents can't start in the
// folder until the clone is done. Remove and Retry need the phone's switch on the
// folder's device; Stop doesn't, since it only stops work. Below that, the
// files a project copy couldn't place in the folder, until you dismiss them,
// which needs no switch, since it only forgets them on this phone.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { failureOf, type SendState } from "@maxhq/shared/agent-view/answer";
import type { Workspace, WorkspaceId } from "@maxhq/shared/bindings";
import { clonePlace, cloneWording } from "@maxhq/shared/clone/words";
import type { ActionResult, CloneState, PlaceFailure } from "@maxhq/shared/data/source";
import { sentence } from "@maxhq/shared/status/format";
import { dismissMissed, missedTitle, useMissed } from "@maxhq/shared/workspaces/missed";
import { cloneOf } from "@maxhq/shared/workspaces/state";

import { useServices, useView } from "../../services";
import { color, font, size } from "../../theme";
import { BannerBar, BannerCard, BannerText } from "../../ui/BannerCard";
import { Button } from "../../ui/Button";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";

/** The clone's state, with what you can do about it. */
const Clone = ({ workspace, clone }: { workspace: Workspace; clone: CloneState }) => {
	const { t } = useI18n();

	const { source } = useServices();
	const [state, setState] = useState<SendState>({ state: "idle" });
	const view = useView((s) => s.view);
	const lets = useLetsPhone(workspace.device);
	const { title, body, command, said } = cloneWording(clone, clonePlace(view, workspace));
	const busy = state.state === "sending";

	const run = (action: (id: WorkspaceId) => Promise<ActionResult>, fallback: string) => {
		setState({ state: "sending" });
		action(workspace.id).then(
			(result) => {
				const failure = failureOf(result);
				setState(failure ? { state: "failed", message: failure } : { state: "idle" });
			},
			(error: unknown) =>
				setState({
					state: "failed",
					message: error instanceof Error && error.message ? error.message : fallback,
				})
		);
	};
	const percent = clone.state === "cloning" ? clone.percent : null;

	return (
		<BannerCard
			label={t("Clone")}
			title={title}
			body={body}
			failure={state.state === "failed" ? state.message : null}
			actions={
				clone.state === "cloning" ? (
					<Button
						label={t("Stop")}
						small
						disabled={busy}
						onPress={() => run(source.cancelClone, t("Couldn't stop the clone."))}
					/>
				) : (
					<>
						<Button
							label={t("Remove")}
							small
							disabled={busy || !lets}
							onPress={() =>
								run(source.removeClone, t("Couldn't remove the folder."))
							}
						/>
						<Button
							label={t("Retry")}
							tone="primary"
							small
							disabled={busy || !lets}
							onPress={() => run(source.retryClone, t("Couldn't retry the clone."))}
						/>
					</>
				)
			}
			foot={clone.state !== "cloning" && !lets ? <NeedsSwitch /> : null}
		>
			{command ? (
				<Text selectable style={styles.command}>
					{command}
				</Text>
			) : null}
			{said ? <BannerText>{said}</BannerText> : null}
			{clone.state === "cloning" ? (
				<View
					accessible
					accessibilityRole="progressbar"
					accessibilityLabel={t("Clone")}
					accessibilityValue={
						percent === null ? undefined : { min: 0, max: 100, now: percent }
					}
					style={styles.track}
				>
					<View
						style={[
							styles.fill,
							{ width: `${percent ?? 100}%` },
							percent === null && styles.unknown,
						]}
					/>
				</View>
			) : null}
		</BannerCard>
	);
};

/** The files a copy couldn't place, until you dismiss them. */
const Missed = ({
	workspace,
	failed,
}: {
	workspace: WorkspaceId;
	failed: readonly PlaceFailure[];
}) => {
	const { t } = useI18n();

	const { source } = useServices();
	return (
		<BannerCard
			label={t("Files not copied")}
			title={missedTitle(failed.length)}
			actions={
				<Button
					label={t("Dismiss")}
					small
					onPress={() => dismissMissed(source, workspace)}
				/>
			}
		>
			<ScrollView style={styles.list} nestedScrollEnabled>
				{failed.map((f) => (
					<View key={f.path} style={styles.missed}>
						<Text numberOfLines={1} ellipsizeMode="middle" style={styles.path}>
							{f.path}
						</Text>
						<BannerText>{sentence(f.reason)}</BannerText>
					</View>
				))}
			</ScrollView>
		</BannerCard>
	);
};

/**
 * A workspace's clone banner, or nothing once the clone is done and every
 * file it was copied with landed.
 */
export const CloneBanner = ({ workspace }: { workspace: WorkspaceId }) => {
	const { source } = useServices();
	const found = useView((s) => s.view.tables.workspace.get(workspace));
	const clone = found ? cloneOf(found) : null;
	const missed = useMissed(source, workspace);
	if (!clone && missed.length === 0) return null;
	return (
		<BannerBar>
			{found && clone ? <Clone workspace={found} clone={clone} /> : null}
			{missed.length > 0 ? <Missed workspace={workspace} failed={missed} /> : null}
		</BannerBar>
	);
};

const styles = StyleSheet.create({
	track: {
		height: 4,
		marginTop: 2,
		borderRadius: 2,
		overflow: "hidden",
		backgroundColor: color.track,
	},
	fill: { height: 4, borderRadius: 2, backgroundColor: color.connecting },
	unknown: { opacity: 0.5 },
	command: { color: color.foreground, fontFamily: font.mono, fontSize: size.meta },
	// About four files show, as on the desktop, and the rest scroll.
	list: { maxHeight: 112, flexGrow: 0 },
	missed: { gap: 1, paddingVertical: 3 },
	path: { color: color.foreground, fontFamily: font.mono, fontSize: size.meta },
});
