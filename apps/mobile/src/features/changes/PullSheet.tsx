// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sheet a pull or merge request is written in: the branch it goes into,
// its title, its description and whether it's a draft. It goes out under
// your name, so nothing opens until its own button says so and you tap it.
// With no sign-in that can open one, the button goes to the sign-in, before
// anything is pushed.
// With commits to push first the button does both, and needs the phone's
// switch as a push does. What you type stays until a request opens.

import { useI18n } from "@maxhq/shared/i18n";

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

import type { AgentId, Changes } from "@maxhq/shared/bindings";
import { type NewPullOffer, pullForm, pullSteps } from "@maxhq/shared/changes/git-form";
import type { GitRunner } from "@maxhq/shared/changes/git-state";
import { draftOf, type PullDraft } from "@maxhq/shared/changes/git-work";
import { MAX_PULL_BODY, MAX_PULL_TITLE, signInBlock } from "@maxhq/shared/changes/pull-offer";
import type { ForgeTerms } from "@maxhq/shared/forge/terms";
import { useNow } from "@maxhq/shared/lib/clock";

import type { Screens } from "../../navigation";
import { useServices, useView } from "../../services";
import { color, font, radius, size, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { ChevronDown } from "../../ui/glyphs";
import { Header } from "../../ui/Header";
import { KeyboardScreen } from "../../ui/KeyboardScreen";
import { NeedsSwitch } from "../phone/everything";
import { Hint, TextField, Tick } from "../tasks/fields";
import { gitWorkIn } from "./git";
import { pickBranch } from "./pick-branch";

/** What the sheet opens. */
export type NewPull = {
	readonly agent: AgentId;
	readonly changes: Changes;
	readonly offer: NewPullOffer;
	readonly terms: ForgeTerms;
	readonly runner: GitRunner;
	/** How many files aren't committed, or null while that isn't known. */
	readonly uncommitted: number | null;
	/** Whether the device takes commands from this phone. */
	readonly lets: boolean;
};

const Form = ({
	agent,
	changes,
	offer,
	terms,
	runner,
	uncommitted,
	lets,
	onClose,
}: NewPull & { onClose: () => void }) => {
	const { t } = useI18n();
	const work = gitWorkIn(useServices());
	const typed = useStore(work.store, (s) => draftOf(s, agent));
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const now = useNow(5000);
	const block = useView(useShallow((s) => signInBlock(s.view, now, agent)));
	const form = pullForm(changes, offer, typed, { runner, block, uncommitted });
	const { draft, base, stuck, signIn, note } = form;
	const gated = offer.pushes && !lets;
	const set = (over: Partial<PullDraft>) => work.setPull(agent, { ...draft, ...over });
	const open = () => {
		const { runner: who, steps } = pullSteps(agent, runner, changes, offer, form);
		onClose();
		work.run(agent, who, steps);
	};
	return (
		<ScrollView
			automaticallyAdjustKeyboardInsets
			keyboardShouldPersistTaps="handled"
			contentContainerStyle={styles.content}
		>
			<View style={styles.branches}>
				<Text selectable style={styles.branch}>
					{offer.head}
				</Text>
				<Text style={styles.into}>{t("into")}</Text>
				<Pressable
					accessibilityRole="button"
					accessibilityLabel={t("Into which branch")}
					accessibilityValue={{ text: base }}
					onPress={() =>
						pickBranch(t("Into which branch"), offer.bases, base, (name) =>
							set({ base: name })
						)
					}
					style={({ pressed }) => [styles.base, pressed && styles.pressed]}
				>
					<Text style={styles.branch}>{base}</Text>
					<ChevronDown size={14} strokeWidth={2.2} color={color.mutedForeground} />
				</Pressable>
			</View>
			<TextField
				label={t("Title")}
				value={draft.title}
				maxLength={MAX_PULL_TITLE}
				onChange={(title) => set({ title })}
			/>
			<TextField
				label={t("Description")}
				placeholder={t("Description, in Markdown")}
				value={draft.body}
				maxLength={MAX_PULL_BODY}
				lines={6}
				onChange={(body) => set({ body })}
			/>
			<Tick
				label={t("Draft")}
				value={draft.draft}
				onChange={(unready) => set({ draft: unready })}
			/>
			{signIn ? (
				<Button
					label={t("Sign in to {{forge}}", { forge: terms.name })}
					tone="primary"
					onPress={() => {
						onClose();
						navigation.navigate("SignIn", { login: signIn });
					}}
				/>
			) : (
				<Button
					label={
						offer.pushes
							? t("Push and open {{short}}", { short: terms.short })
							: t("Open {{short}}", { short: terms.short })
					}
					tone="primary"
					disabled={!form.ready || gated}
					onPress={open}
				/>
			)}
			{stuck !== null ? (
				<Hint warn>{stuck}</Hint>
			) : gated ? (
				<NeedsSwitch />
			) : (
				<Hint>{t("Opens under your name on {{forge}}", { forge: terms.name })}</Hint>
			)}
			{note !== null ? <Hint>{note}</Hint> : null}
		</ScrollView>
	);
};

/** The sheet a request is written in, open while `pull` is set. */
export const PullSheet = ({ pull, onClose }: { pull: NewPull | null; onClose: () => void }) => {
	const { t } = useI18n();
	return (
		<Modal
			visible={pull !== null}
			animationType="slide"
			presentationStyle="pageSheet"
			onRequestClose={onClose}
		>
			{pull ? (
				<KeyboardScreen style={styles.screen}>
					<Header
						title={t("Open {{short}}", { short: pull.terms.short })}
						sheet
						back={{ label: t("Close"), onPress: onClose, close: true }}
					/>
					<Form {...pull} onClose={onClose} />
				</KeyboardScreen>
			) : null}
		</Modal>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { gap: 14, padding: 14, paddingBottom: 40 },
	branches: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 },
	branch: {
		flexShrink: 1,
		color: color.foreground,
		fontFamily: font.mono,
		fontSize: size.small,
	},
	into: { color: color.mutedForeground, fontSize: size.small },
	base: {
		maxWidth: "100%",
		minHeight: TOUCH,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 12,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.subpanel,
	},
	pressed: { backgroundColor: color.accent },
});
