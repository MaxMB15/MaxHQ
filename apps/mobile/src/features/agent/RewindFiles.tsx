// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files' part of the sheet "Edit from here" opens, sized for a phone:
// a row that ticks the files only the agent's turns changed, a few lines on
// what happens to the rest, and a row for each list that opens it. In a
// list each file is a row of its own to tick, with what going back does to
// it and why it's there, but for those MaxHQ never saved, which can't be
// ticked. Then what the sheet shows when some files stayed, by name.

import { formatNumber, useI18n } from "@maxhq/shared/i18n";

import { type ReactNode, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { RewoundNews } from "@maxhq/shared/agent-view/rewind";
import {
	type FileLists,
	type FileRow,
	type FileSection,
	FILES_WORDS,
	fileSections,
	filesSummary,
	hasAllTick,
	type MoreRow,
	putBackLabel,
	toldWords,
	type useFileTicks,
} from "@maxhq/shared/agent-view/rewind-files";

import { color, font, radius, size, TOUCH } from "../../theme";
import { CheckBox } from "../../ui/CheckBox";
import { ChevronDown, ChevronUp } from "../../ui/glyphs";
import { FileName } from "../changes/FileWords";

/** The ticks of a plan's lists and what changes them. */
export type Ticks = ReturnType<typeof useFileTicks>;

/**
 * A row with a label that opens what's under it, as each kind of thing that
 * stays and each list of files does. `first` leaves out the line above it.
 */
export const OpenRow = ({
	label,
	count,
	first,
	children,
	startOpen = false,
}: {
	label: string;
	count?: number;
	first: boolean;
	children: ReactNode;
	startOpen?: boolean;
}) => {
	useI18n();
	const [open, setOpen] = useState(startOpen);
	const Icon = open ? ChevronUp : ChevronDown;
	return (
		<View style={first ? null : styles.next}>
			<Pressable
				accessibilityRole="button"
				accessibilityState={{ expanded: open }}
				onPress={() => setOpen(!open)}
				style={({ pressed }) => [styles.row, pressed && styles.pressed]}
			>
				<Text style={styles.label}>{label}</Text>
				{count === undefined ? null : (
					<Text style={styles.count}>{formatNumber(count)}</Text>
				)}
				<Icon size={15} strokeWidth={2.2} color={color.mutedForeground} />
			</Pressable>
			{open ? <View style={styles.list}>{children}</View> : null}
		</View>
	);
};

// The room a tick takes, for a row that has none to line up with those that do.
const NoTick = () => <View style={styles.noTick} />;

const File = ({ row, ticks, off }: { row: FileRow; ticks: Ticks; off: boolean }) => {
	const { id } = row;
	const file = {
		path: row.path,
		status: row.removes ? "removed" : "modified",
		from: null,
	} as const;
	const words = (
		<>
			{id === null ? <NoTick /> : <CheckBox checked={row.ticked} />}
			<FileName file={file} note={row.why ?? undefined} />
			{row.change ? <Text style={styles.change}>{row.change}</Text> : null}
		</>
	);
	return id === null ? (
		<View style={styles.file}>{words}</View>
	) : (
		<Pressable
			accessibilityRole="checkbox"
			accessibilityLabel={FILES_WORDS.tick(row.path)}
			accessibilityHint={row.why ?? undefined}
			accessibilityState={{ checked: row.ticked, disabled: off }}
			disabled={off}
			onPress={() => ticks.one(id, !row.ticked)}
			style={({ pressed }) => [styles.file, pressed && styles.pressed]}
		>
			{words}
		</Pressable>
	);
};

const More = ({ more, ticks, off }: { more: MoreRow; ticks: Ticks; off: boolean }) => {
	const { tick } = more;
	const words = (
		<>
			{tick === null ? <NoTick /> : <CheckBox checked={tick} />}
			<Text style={styles.more}>{more.text}</Text>
		</>
	);
	return tick === null ? (
		<View style={styles.file}>{words}</View>
	) : (
		<Pressable
			accessibilityRole="checkbox"
			accessibilityLabel={FILES_WORDS.rest(more.count)}
			accessibilityState={{ checked: tick, disabled: off }}
			disabled={off}
			onPress={() => ticks.rest(!tick)}
			style={({ pressed }) => [styles.file, pressed && styles.pressed]}
		>
			{words}
		</Pressable>
	);
};

const Section = ({
	section,
	ticks,
	off,
	first,
	startOpen,
}: {
	section: FileSection;
	ticks: Ticks;
	off: boolean;
	first: boolean;
	startOpen: boolean;
}) => (
	<OpenRow
		label={section.title}
		count={section.rows.length + (section.more?.count ?? 0)}
		first={first}
		startOpen={startOpen}
	>
		{section.rows.map((row, i) => (
			// Two names that aren't Unicode can look the same, so the place tells them apart.
			<File key={`${row.id ?? "unsaved"} ${i}`} row={row} ticks={ticks} off={off} />
		))}
		{section.more ? <More more={section.more} ticks={ticks} off={off} /> : null}
	</OpenRow>
);

/**
 * The tick for the files, what happens to each kind, and a row for each
 * list. The lists start open when only files that may hold someone else's
 * work changed, since ticking one of those is all there is to do. `off`
 * holds the ticks still while the agent goes back with them.
 */
export const FilesPart = ({
	lists,
	ticks,
	off,
}: {
	lists: FileLists;
	ticks: Ticks;
	off: boolean;
}) => {
	useI18n();
	const all = hasAllTick(lists, ticks.ticks);
	const label = putBackLabel(lists, ticks.ticks);
	const sections = fileSections(lists, ticks.ticks);
	return (
		<View style={styles.part}>
			{all ? (
				<Pressable
					accessibilityRole="checkbox"
					accessibilityLabel={label}
					accessibilityState={{ checked: ticks.count > 0, disabled: off }}
					disabled={off}
					onPress={() => ticks.all()}
					style={({ pressed }) => [styles.group, styles.row, pressed && styles.pressed]}
				>
					<CheckBox checked={ticks.count > 0} />
					<Text style={styles.all}>{label}</Text>
				</Pressable>
			) : null}
			{filesSummary(lists, ticks.ticks).map((line) => (
				<Text key={line} style={styles.text}>
					{line}
				</Text>
			))}
			<View style={styles.group}>
				{sections.map((section, i) => (
					<Section
						key={section.key}
						section={section}
						ticks={ticks}
						off={off}
						first={i === 0}
						startOpen={!all && section.key === "ask"}
					/>
				))}
			</View>
		</View>
	);
};

/** What came of the files when some stayed: what went, and each that stayed with why. */
export const Told = ({ news }: { news: RewoundNews }) => {
	useI18n();
	const words = toldWords(news.how, news.files);
	return (
		<View style={styles.part}>
			<Text style={styles.text}>{words.went}</Text>
			{words.cut ? <Text style={styles.text}>{words.cut}</Text> : null}
			{words.heading ? (
				<View style={styles.part}>
					<Text accessibilityRole="header" style={styles.heading}>
						{words.heading}
					</Text>
					<View style={[styles.group, styles.list, styles.told]}>
						{words.rows.map(({ path, why }, i) => (
							<View key={`${path} ${i}`} style={styles.left}>
								<Text selectable style={styles.path}>
									{path}
								</Text>
								<Text style={styles.why}>{why}</Text>
							</View>
						))}
						{words.more ? <Text style={styles.more}>{words.more}</Text> : null}
					</View>
				</View>
			) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	part: { gap: 10 },
	text: { color: color.secondaryForeground, fontSize: size.body, lineHeight: 20 },
	heading: { color: color.foregroundStrong, fontSize: size.body, fontWeight: "600" },
	group: {
		overflow: "hidden",
		borderRadius: radius.lg,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	next: { borderTopColor: color.rowDivider, borderTopWidth: StyleSheet.hairlineWidth },
	row: {
		minHeight: TOUCH,
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingHorizontal: 14,
		paddingVertical: 10,
	},
	pressed: { backgroundColor: color.accent },
	all: { flex: 1, color: color.foreground, fontSize: size.body, fontWeight: "600" },
	label: { flex: 1, color: color.foreground, fontSize: size.body, fontVariant: ["tabular-nums"] },
	count: { color: color.mutedForeground, fontSize: size.small, fontVariant: ["tabular-nums"] },
	list: { paddingBottom: 6 },
	file: {
		minHeight: TOUCH,
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingHorizontal: 14,
		paddingVertical: 6,
	},
	noTick: { width: 18 },
	change: { color: color.mutedForeground, fontSize: size.pill },
	more: { flex: 1, color: color.mutedForeground, fontSize: size.meta },
	told: { paddingTop: 6, paddingHorizontal: 14, gap: 8 },
	left: { gap: 1 },
	path: { color: color.foreground, fontFamily: font.mono, fontSize: size.small },
	why: { color: color.mutedForeground, fontSize: size.meta },
});
