// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The messages the agent list's search finds in every conversation, under
// the agents that match by name. Every device the list shows is asked at
// once, and a tap opens the agent at the message. It has its own state, so
// an answer that comes in draws this group again and not the list above it.

import { useI18n } from "@maxhq/shared/i18n";

import { memo, useEffect, useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useStore } from "zustand";

import {
	conversationNotes,
	createConversations,
	type SearchDevice,
	searchDevices,
} from "@maxhq/shared/find/conversations";
import {
	type Entry,
	groupAside,
	groupTitle,
	messageGroup,
	type MessagePlace,
} from "@maxhq/shared/palette/entries";
import type { ViewState } from "@maxhq/shared/view/replica";

import { useServices } from "../../services";
import { color, radius, size } from "../../theme";
import { MessageSquareText } from "../../ui/glyphs";
import { Marked } from "../../ui/Marked";

const Hit = memo(({ entry, onOpen }: { entry: Entry; onOpen: (message: MessagePlace) => void }) => {
	const { target } = entry;
	if (target.kind !== "message") return null;
	return (
		<Pressable
			accessibilityRole="link"
			onPress={() => onOpen(target)}
			style={({ pressed }) => [styles.hit, pressed && styles.pressed]}
		>
			<MessageSquareText size={14} strokeWidth={1.9} color={color.mutedForeground} />
			<View style={styles.text}>
				<View style={styles.line}>
					<Text style={styles.title} numberOfLines={1}>
						{entry.title}
					</Text>
					{entry.hint ? <Text style={styles.meta}>{entry.hint}</Text> : null}
				</View>
				<Text style={styles.meta} numberOfLines={1}>
					{entry.detail}
				</Text>
				<Text style={styles.excerpt} numberOfLines={2}>
					<Marked spans={entry.excerpt ?? []} />
				</Text>
			</View>
		</Pressable>
	);
});
Hit.displayName = "ConversationHit";

/** What was said about `query` in the conversations of `view`'s agents. Nothing for an empty or short one. */
export const Conversations = ({
	query,
	view,
	now,
	onOpen,
}: {
	query: string;
	view: ViewState;
	now: number;
	onOpen: (message: MessagePlace) => void;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	// As text, to tell when they changed: the list stays open for long, and a
	// device that connects meanwhile is searched too.
	const devices = useMemo(() => JSON.stringify(searchDevices(view)), [view]);
	const conversations = useMemo(
		() => createConversations(source, () => JSON.parse(devices) as SearchDevice[]),
		[source, devices]
	);
	useEffect(() => conversations.type(query), [conversations, query]);
	useEffect(() => () => conversations.stop(), [conversations]);
	const said = useStore(conversations.store);
	const group = useMemo(() => messageGroup(view, said.hits, now), [view, said.hits, now]);
	if (said.query === "") return null;

	const aside = group && groupAside(group, said.more);
	const notes = conversationNotes(said);
	return (
		<View style={styles.group}>
			<View style={styles.heading}>
				<Text accessibilityRole="header" style={styles.name}>
					{groupTitle("message")}
				</Text>
				{aside ? <Text style={styles.meta}>{aside}</Text> : null}
			</View>
			{group?.entries.map((entry) => (
				<Hit key={entry.key} entry={entry} onOpen={onOpen} />
			))}
			{!group && !said.searching ? (
				<Text style={styles.note}>{t("Nothing matches")}</Text>
			) : null}
			{notes.length > 0 ? (
				<View accessibilityLiveRegion="polite">
					{notes.map((note) => (
						<Text key={note} style={styles.note}>
							{note}
						</Text>
					))}
				</View>
			) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	group: { marginTop: 6 },
	heading: {
		minHeight: 30,
		flexDirection: "row",
		alignItems: "center",
		gap: 12,
		paddingHorizontal: 8,
	},
	name: { flex: 1, color: color.mutedForeground, fontSize: size.meta, fontWeight: "600" },
	hit: {
		flexDirection: "row",
		gap: 10,
		paddingHorizontal: 10,
		paddingVertical: 8,
		borderRadius: radius.sm,
	},
	pressed: { backgroundColor: color.accent },
	text: { flex: 1, minWidth: 0, gap: 2 },
	line: { flexDirection: "row", alignItems: "baseline", gap: 10 },
	title: { flex: 1, color: color.foregroundStrong, fontSize: size.body },
	meta: { color: color.mutedForeground, fontSize: size.meta },
	excerpt: { color: color.secondaryForeground, fontSize: size.meta, lineHeight: 17 },
	note: {
		color: color.mutedForeground,
		fontSize: size.meta,
		paddingHorizontal: 10,
		paddingVertical: 4,
	},
});
