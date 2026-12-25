// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A PR's Files and Checks tabs, as on the desktop. Files come a page at a
// time, each with its diff in the phone's diff view. Checks group as
// failing, pending, passing and skipped; a GitLab merge request has one per
// job of its pipeline. A failing check runs again as you, and goes in the
// message of an agent linked to the PR. Comments on lines go through the
// desktop or the forge. Pulling a tab down reads it again.

import { formatNumber, t, useI18n } from "@maxhq/shared/i18n";

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { memo, type ReactNode, useCallback, useMemo } from "react";
import { FlatList, ScrollView, StyleSheet, Text, View } from "react-native";

import type { DeviceId, PullCheck, PullFile, PullKey } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { rerunChecks } from "@maxhq/shared/pulls/act";
import { pullSignIn } from "@maxhq/shared/pulls/devices";
import {
	CHECK_GROUPS,
	CHECK_STATE,
	checksLabel,
	FILE_STATUS,
	pullFileEdit,
} from "@maxhq/shared/pulls/look";
import { readOf } from "@maxhq/shared/pulls/read";
import { pullPage } from "@maxhq/shared/forge/forges";
import { termsFor } from "@maxhq/shared/forge/terms";
import type { SnippetPill } from "@maxhq/shared/pills/draft";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { checksSnippet, pullReaders } from "@maxhq/shared/pulls/to-agent";
import { appSettingsUrl, appSlugOn } from "@maxhq/shared/settings/github-sign-in";

import type { Screens } from "../../navigation";
import { useServices, useSteadyView, useView } from "../../services";
import { color, font, size } from "../../theme";
import { Button } from "../../ui/Button";
import { choose } from "../../ui/choose";
import { usePullToRefresh } from "../../ui/Refresh";
import { PatchView } from "../agent/PatchView";
import { type Doing, usePullAct } from "./act";
import { ActedNote, ChecksMark, OutLink, PullSize, UnknownChecksBanner } from "./look";
import { pullId, pullWords } from "./pulls";
import { dropPulls, usePaged, usePullDrops, useRead } from "./read";

/** A tab's loading line, or its failure in words. */
export const Status = ({ error, what }: { error: string | null; what: string }) => {
	const { t } = useI18n();
	return error ? (
		<Text style={[styles.quiet, styles.error]} accessibilityRole="alert">
			{t("Couldn't read the {{what}}. {{message}}", { what: what, message: error })}
		</Text>
	) : (
		<Text style={styles.quiet}>{t("Reading the {{what}}", { what: what })}</Text>
	);
};

export const Quiet = ({ children }: { children: ReactNode }) => (
	<Text style={styles.quiet}>{children}</Text>
);

/**
 * One changed file with its diff, or a line saying there's none: GitHub's
 * words for a PR, `noPatch` for any other diff.
 */
export const FileRow = memo(({ file, noPatch }: { file: PullFile; noPatch?: string }) => {
	useI18n();
	const changes = useMemo(() => [pullFileEdit(file)], [file]);
	return (
		<View style={styles.file}>
			<View style={styles.fileHead}>
				<Text style={styles.fileStatus}>{FILE_STATUS[file.status]}</Text>
				<Text style={styles.path} numberOfLines={1} ellipsizeMode="head">
					{file.path}
				</Text>
				<PullSize pull={file} />
			</View>
			{file.patch ? (
				<PatchView changes={changes} />
			) : (
				<Quiet>{noPatch ?? t("GitHub shows no diff for this file.")}</Quiet>
			)}
		</View>
	);
});
FileRow.displayName = "PullFileRow";

type TabProps = { device: DeviceId; pull: PullKey };

/** A tab that links to the PR's page: the page maxd read, where the PR came with one. */
type PageProps = TabProps & { page?: string | null };

/** The PR's changed files, a page at a time. */
export const PullFilesTab = ({ device, pull, page }: PageProps) => {
	const { t } = useI18n();

	const { source } = useServices();
	const files = usePaged(
		`${device}\n${pullId(pull)}`,
		async (page) => {
			const got = readOf(
				await source.pullFiles(device, pull.repo, pull.number, page, pull.host),
				"pull_files"
			);
			return { items: got.files, more: got.more };
		},
		usePullDrops()
	);
	const refresh = usePullToRefresh(files.reload);
	const noDiff = pull.forge === "gitlab" ? pullWords(pull.forge).noDiff() : undefined;
	return (
		<FlatList
			data={files.data ?? []}
			keyExtractor={(file) => file.path}
			contentContainerStyle={styles.content}
			refreshControl={refresh}
			ListHeaderComponent={
				<OutLink url={pullPage(pull, { url: page }, "files")}>
					{termsFor(pull).open}
				</OutLink>
			}
			renderItem={({ item }) => <FileRow file={item} noPatch={noDiff} />}
			ListEmptyComponent={
				files.data ? (
					<Quiet>{t("No files changed")}</Quiet>
				) : (
					<Status error={files.error} what="files" />
				)
			}
			ListFooterComponent={
				files.data ? (
					<>
						{files.more ? (
							<View style={styles.more}>
								<Button
									label={
										files.reading
											? t("Reading more files")
											: t("Show more files")
									}
									small
									disabled={files.reading}
									onPress={files.next}
								/>
							</View>
						) : null}
						{files.nextError ? (
							<Status error={files.nextError} what="next files" />
						) : null}
					</>
				) : undefined
			}
		/>
	);
};

export type AddSnippet = (snippet: SnippetPill) => void;

/**
 * Puts something of the PR in the message of an agent linked to it, one you
 * pick when there are several, and goes there. Null when none takes messages.
 */
export const useAddToMessage = (pull: PullKey): AddSnippet | null => {
	const { t } = useI18n();
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const view = useView((s) => s.view);
	const readers = useMemo(() => pullReaders(view, pull), [view, pull]);
	const add = useCallback<AddSnippet>(
		(snippet) => {
			const to = (agent: string) => {
				quoteInbox.send(agent, snippet, true);
				navigation.popTo("Agent", { agent });
			};
			const [only] = readers;
			if (only && readers.length === 1) to(only.id);
			else
				choose(
					t("Add to message"),
					readers.map(({ id, title }) => ({ label: title, pick: () => to(id) }))
				);
		},
		[navigation, readers, t]
	);
	return readers.length > 0 ? add : null;
};

const CheckRow = ({
	check,
	busy,
	onAgain,
	onAdd,
}: {
	check: PullCheck;
	/** Whether something you did to the PR is on its way. */
	busy: boolean;
	/** Runs it again, by the ID its device gave that. */
	onAgain?: (id: string) => void;
	onAdd?: () => void;
}) => {
	const { t } = useI18n();
	const again = check.rerun?.state === "ready" ? check.rerun.id : null;
	return (
		<View>
			<View style={styles.check}>
				<Text style={styles.checkName} numberOfLines={2}>
					{check.name}
				</Text>
				<Text style={[styles.checkState, check.state === "failing" && styles.error]}>
					{CHECK_STATE[check.state]}
				</Text>
				{/* A link starts at the top of what it's in. */}
				{check.url ? (
					<View>
						<OutLink url={check.url}>{t("Details")}</OutLink>
					</View>
				) : null}
			</View>
			{onAdd || (onAgain && again !== null) ? (
				<View style={styles.checkButtons}>
					{onAgain && again !== null ? (
						<Button
							small
							label={t("Run again")}
							hint={t("Run {{name}} again", { name: check.name })}
							disabled={busy}
							onPress={() => onAgain(again)}
						/>
					) : null}
					{onAdd ? <Button small label={t("Add to message")} onPress={onAdd} /> : null}
				</View>
			) : null}
		</View>
	);
};

/** What the GitHub App lacks to run checks again, and the way to its page. */
const NeedsActions = ({ device }: { device: DeviceId }) => {
	const { t } = useI18n();
	const slug = useView((s) => appSlugOn(s.view, device));
	return (
		<View style={styles.needs}>
			<Quiet>
				{t(
					"To run failed checks again from here, set Actions to Read and write on your GitHub App and accept the change."
				)}
			</Quiet>
			{slug ? (
				<OutLink url={`${appSettingsUrl(slug)}/permissions`}>
					{t("Open its permissions")}
				</OutLink>
			) : null}
		</View>
	);
};

// How long the forge may take to show a check that runs again.
const AGAIN_SHOWS_MS = 6_000;

/**
 * The PR's checks on its head, grouped by how each stands. The failed ones
 * run again while the PR is open at `headSha` and your sign-in can.
 */
export const PullChecksTab = ({ device, pull, headSha }: TabProps & { headSha: string | null }) => {
	const { t } = useI18n();

	const { source } = useServices();
	const checks = useRead(
		`${device}\n${pullId(pull)}`,
		async () => {
			const { state, checks } = readOf(
				await source.pullChecks(device, pull.repo, pull.number, pull.host),
				"pull_checks"
			);
			return { state, checks };
		},
		usePullDrops()
	);
	const refresh = usePullToRefresh(checks.reload);
	const add = useAddToMessage(pull);
	const { note, busy, act } = usePullAct<"rerun">();
	const ready = pullSignIn(useSteadyView(), useNow(5000), pull).state === "ready";
	const again =
		headSha !== null && ready
			? async (check: string | null) => {
					const at = { key: pull, headSha };
					const run: Doing = (source, view, now) =>
						rerunChecks(source, view, now, at, check);
					if (await act("rerun", run, "rerun")) setTimeout(dropPulls, AGAIN_SHOWS_MS);
				}
			: null;

	const body = (): ReactNode => {
		if (!checks.data) return <Status error={checks.error} what="checks" />;
		const { state, checks: all } = checks.data;
		// Only a GitHub App leaves checks unknown, until you accept its new permissions.
		if (state === "unknown" && pull.forge !== "gitlab")
			return <UnknownChecksBanner repo={pull.repo} device={device} />;
		if (all.length === 0) return <Quiet>{pullWords(pull.forge).noChecks()}</Quiet>;
		return (
			<>
				<View style={styles.overall}>
					<ChecksMark state={state} />
					<Text style={styles.overallText}>{checksLabel(state)}</Text>
				</View>
				<ActedNote note={note} />
				{CHECK_GROUPS.map(({ state: group, title }) => {
					const inGroup = all.filter((check) => check.state === group);
					if (inGroup.length === 0) return null;
					return (
						<View key={group} accessibilityLabel={title} style={styles.group}>
							<View style={styles.groupHead}>
								<Text style={styles.heading} accessibilityRole="header">
									{title} {formatNumber(inGroup.length)}
								</Text>
								{again && inGroup.some(({ rerun }) => rerun?.state === "ready") ? (
									<Button
										small
										label={t("Re-run failed")}
										disabled={busy !== null}
										onPress={() => void again(null)}
									/>
								) : null}
							</View>
							{inGroup.some(({ rerun }) => rerun?.state === "needs_permission") ? (
								<NeedsActions device={device} />
							) : null}
							{inGroup.map((check) => (
								<CheckRow
									key={`${check.name}:${check.url ?? ""}`}
									check={check}
									busy={busy !== null}
									onAgain={again ? (id) => void again(id) : undefined}
									onAdd={
										add && group === "failing"
											? () => add(checksSnippet(pull, [check]))
											: undefined
									}
								/>
							))}
						</View>
					);
				})}
			</>
		);
	};
	return (
		<ScrollView contentContainerStyle={styles.content} refreshControl={refresh}>
			{body()}
		</ScrollView>
	);
};

const styles = StyleSheet.create({
	content: { gap: 14, padding: 14, paddingBottom: 40 },
	quiet: { color: color.mutedForeground, fontSize: size.small },
	error: { color: color.errorText },
	file: { gap: 6 },
	fileHead: { flexDirection: "row", alignItems: "center", gap: 8 },
	fileStatus: { color: color.mutedForeground, fontSize: size.meta },
	path: {
		flex: 1,
		color: color.foreground,
		fontFamily: font.mono,
		fontSize: size.meta,
	},
	more: { alignItems: "flex-start" },
	overall: { flexDirection: "row", alignItems: "center", gap: 6 },
	overallText: { color: color.secondaryForeground, fontSize: size.small },
	group: { gap: 2 },
	heading: {
		color: color.secondaryForeground,
		fontSize: size.tiny,
		fontWeight: "600",
		paddingBottom: 2,
	},
	groupHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
	needs: { gap: 4, paddingBottom: 4 },
	checkButtons: { flexDirection: "row", gap: 8, paddingBottom: 8 },
	check: { minHeight: 32, flexDirection: "row", alignItems: "center", gap: 8 },
	checkName: { flex: 1, color: color.foreground, fontSize: size.small },
	checkState: { color: color.mutedForeground, fontSize: size.meta },
});
