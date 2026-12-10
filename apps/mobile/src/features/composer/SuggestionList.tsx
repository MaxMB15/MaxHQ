// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The list a field's `@`, `#`, `$` or `/` opens above the keyboard: what
// the menu offers, under a heading for each kind, or why it has nothing
// yet. A tap puts the option in place of the word, and the keyboard stays
// up. It never covers the screen, so typing goes on while it shows. A
// command's row reads as the desktop's: its name, what it takes dimmed,
// what it does, and where it comes from unless the CLI ships it.

import type { SlashCommand } from "@maxhq/shared/bindings";
import { sourceTag } from "@maxhq/shared/composer/commands";
import {
	groupAside,
	groupName,
	type MenuContents,
	type MenuFinds,
	menuGroups,
	menuLabel,
	type MenuOption,
	menuStatus,
	optionText,
} from "@maxhq/shared/composer/menu";
import type { TriggerKind } from "@maxhq/shared/pills/trigger";
import { memo, useMemo } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import { color, font, size, tint } from "../../theme";

type Row =
	| {
			readonly type: "heading";
			readonly kind: MenuOption["kind"];
			/** The count on the heading's right, as the `/` menu has it. */
			readonly aside: string | null;
	  }
	| { readonly type: "option"; readonly option: MenuOption };

const HEADING = 30;
const OPTION = 40;

const keyOf = (row: Row, index: number): string =>
	row.type === "heading" ? `heading:${row.kind}` : `option:${index}`;

const Heading = memo(({ kind, aside }: { kind: MenuOption["kind"]; aside: string | null }) => (
	<View style={styles.headingRow} accessibilityRole="header">
		<Text style={styles.heading} numberOfLines={1}>
			{groupName(kind)}
		</Text>
		{aside ? (
			<Text style={styles.aside} numberOfLines={1}>
				{aside}
			</Text>
		) : null}
	</View>
));
Heading.displayName = "Heading";

const CommandOption = memo(
	({
		option,
		command,
		onPick,
	}: {
		option: MenuOption;
		command: SlashCommand;
		onPick: (option: MenuOption) => void;
	}) => {
		const tag = sourceTag(command.source);
		const said = [`/${command.name}`, command.hint, command.description, tag];
		return (
			<Pressable
				accessibilityRole="button"
				accessibilityLabel={said.filter(Boolean).join(", ")}
				onPress={() => onPick(option)}
				hitSlop={{ top: 2, bottom: 2 }}
				style={({ pressed }) => [styles.option, pressed && styles.pressed]}
			>
				<Text style={styles.command} numberOfLines={1}>
					/{command.name}
				</Text>
				{command.hint ? (
					<Text style={styles.commandHint} numberOfLines={1}>
						{command.hint}
					</Text>
				) : null}
				<Text style={styles.description} numberOfLines={1}>
					{command.description}
				</Text>
				{tag ? (
					<Text style={styles.tag} numberOfLines={1}>
						{tag}
					</Text>
				) : null}
			</Pressable>
		);
	}
);
CommandOption.displayName = "CommandOption";

const Option = memo(
	({ option, onPick }: { option: MenuOption; onPick: (option: MenuOption) => void }) => {
		const { label, detail } = optionText(option);
		return (
			<Pressable
				accessibilityRole="button"
				accessibilityLabel={detail ? `${label}, ${detail}` : label}
				onPress={() => onPick(option)}
				hitSlop={{ top: 2, bottom: 2 }}
				style={({ pressed }) => [styles.option, pressed && styles.pressed]}
			>
				<Text style={styles.label} numberOfLines={1}>
					{label}
				</Text>
				{detail ? (
					<Text style={styles.detail} numberOfLines={1}>
						{detail}
					</Text>
				) : null}
			</Pressable>
		);
	}
);
Option.displayName = "Option";

/** The open menu's options, or its status while it has none. */
export const SuggestionList = ({
	kind,
	contents,
	finds,
	onPick,
}: {
	kind: TriggerKind;
	contents: MenuContents;
	/** What the field's `@` finds, for the words that name it. */
	finds: MenuFinds;
	onPick: (option: MenuOption) => void;
}) => {
	const rows = useMemo(
		(): Row[] =>
			menuGroups(contents.options).flatMap((group): Row[] => [
				{ type: "heading", kind: group.kind, aside: groupAside(group.kind, contents) },
				...group.options.map((option): Row => ({ type: "option", option })),
			]),
		[contents]
	);
	const status = menuStatus(kind, contents, finds);
	return (
		<View style={styles.panel} accessibilityLabel={menuLabel(kind, finds)}>
			{status !== null ? (
				<Text style={styles.status} accessibilityLiveRegion="polite">
					{status}
				</Text>
			) : (
				<FlatList
					data={rows}
					keyExtractor={keyOf}
					keyboardShouldPersistTaps="always"
					renderItem={({ item }) =>
						item.type === "heading" ? (
							<Heading kind={item.kind} aside={item.aside} />
						) : item.option.kind === "command" ? (
							<CommandOption
								option={item.option}
								command={item.option.command}
								onPick={onPick}
							/>
						) : (
							<Option option={item.option} onPick={onPick} />
						)
					}
				/>
			)}
		</View>
	);
};

const styles = StyleSheet.create({
	panel: {
		maxHeight: 220,
		borderColor: color.input,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 10,
		backgroundColor: color.card,
		overflow: "hidden",
	},
	headingRow: {
		height: HEADING,
		paddingHorizontal: 12,
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
	},
	heading: {
		flexShrink: 1,
		color: color.mutedForeground,
		fontSize: size.tiny,
		fontWeight: "600",
	},
	aside: { marginLeft: "auto", color: color.subtleForeground, fontSize: size.tiny },
	option: {
		height: OPTION,
		paddingHorizontal: 12,
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
	},
	pressed: { backgroundColor: color.accent },
	label: { flexShrink: 1, color: color.foreground, fontSize: size.body },
	detail: { flexShrink: 0, maxWidth: "45%", color: color.mutedForeground, fontSize: size.meta },
	status: { padding: 12, color: color.mutedForeground, fontSize: size.small },
	command: {
		flexShrink: 0,
		maxWidth: "45%",
		color: color.foreground,
		fontFamily: font.mono,
		fontSize: size.small,
	},
	commandHint: {
		flexShrink: 1,
		maxWidth: "25%",
		color: color.subtleForeground,
		fontFamily: font.mono,
		fontSize: size.meta,
	},
	description: { flex: 1, color: color.mutedForeground, fontSize: size.meta },
	tag: {
		flexShrink: 0,
		paddingHorizontal: 6,
		borderRadius: 4,
		overflow: "hidden",
		color: color.secondaryForeground,
		backgroundColor: tint(color.secondaryForeground, 0.12),
		fontSize: size.pill,
	},
});
