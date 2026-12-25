// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The app's sheet and confirm card, the same on iOS and Android, drawing
// what `choose`, `showSheet`, `confirm` and `answer` ask (choose-sheet.ts).
// The sheet comes up from the bottom with a grab handle, a header with a
// back and a close button, optional tiles, choices in rounded groups and a
// footer line; it scrolls past 85% of the screen. The card asks before
// something with a red action. A tap outside, a swipe down on the handle or
// header, the close button and Android's back close either. Both slide, and
// only fade while the phone is set to reduce motion. Mount it once.
//
// On iOS it draws in a layer over the whole window (FullWindowOverlay)
// rather than in a Modal. A Modal at the app's root can't present over a
// screen that is itself presented as a modal, and iOS refuses to present a
// dialog while another dismisses. The layer presents nothing, so it shows
// over modal screens and sheets alike, and a pick that opens a dialog or a
// screen runs once the layer is gone, with nothing left to wait for.
// Android stacks its dialogs, so there it's a see-through Modal, which also
// takes the back button.

import { useI18n } from "@maxhq/shared/i18n";

import * as Haptics from "expo-haptics";
import {
	type ComponentType,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useState,
} from "react";
import {
	Animated,
	Easing,
	Keyboard,
	Modal,
	PanResponder,
	Platform,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	useWindowDimensions,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import { useStore } from "zustand";

import { color, size, tint, TOUCH } from "../theme";
import {
	back,
	type CardBox,
	type Choice,
	type ConfirmCard,
	closed,
	dismiss,
	pick,
	press,
	type SheetIcon,
	type SheetPage,
	type SheetSection,
	sheetState,
	type Showing,
	tick,
} from "./choose-sheet";
import { ActivityDot } from "./Dot";
import {
	Activity,
	ArrowRightLeft,
	Check,
	ChevronLeft,
	ChevronRight,
	CircleStop,
	Copy,
	Cpu,
	FileDiff,
	FileDown,
	Gauge,
	GitFork,
	GitPullRequest,
	Info,
	KeyRound,
	Lock,
	MessageSquareText,
	Pencil,
	PencilLine,
	Play,
	Plug,
	Search,
	Share,
	Shield,
	Split,
	Trash,
	TriangleAlert,
	X,
} from "./glyphs";
import { LineList } from "./LineList";
import { useReduceMotion } from "./motion";

type Glyph = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

const ICON: Readonly<Record<SheetIcon, Glyph>> = {
	access: KeyRound,
	alert: TriangleAlert,
	changes: FileDiff,
	copy: Copy,
	delete: Trash,
	details: Info,
	edit: PencilLine,
	effort: Gauge,
	export: FileDown,
	find: Search,
	fork: Split,
	link: GitPullRequest,
	model: Cpu,
	move: ArrowRightLeft,
	permission: Shield,
	prompts: MessageSquareText,
	rename: Pencil,
	run: Play,
	running: Plug,
	share: Share,
	stop: CircleStop,
	subAgents: GitFork,
	usage: Activity,
};

// The sheet's own measures, from the approved design. The theme's corner
// radii stop at 11 for panels; a sheet, its groups and its card are rounder,
// and its title sits between the theme's heading and title sizes.
const SHEET_RADIUS = 26;
const GROUP_RADIUS = 14;
const CARD_RADIUS = 30;
const BUTTON_RADIUS = 16;
const TITLE_SIZE = 17;
const ROW_HEIGHT = TOUCH + 2;
// Where a row's divider starts when an icon or a radio leads it, so the
// line runs under the label as the groups in the design do.
const DIVIDER_INSET = 44;
// How far down a swipe, or how fast, closes the sheet.
const SWIPE_CLOSE = 90;
const SWIPE_SPEED = 0.9;

/** Picks with a light tick, as a picker's detents do. */
const choose = (choice: Choice) => {
	void Haptics.selectionAsync();
	pick(choice);
};

const RoundButton = ({
	label,
	onPress,
	children,
}: {
	label: string;
	onPress: () => void;
	children: ReactNode;
}) => (
	<Pressable
		accessibilityRole="button"
		accessibilityLabel={label}
		hitSlop={7}
		onPress={onPress}
		style={({ pressed }) => [styles.round, pressed && styles.roundPressed]}
	>
		{children}
	</Pressable>
);

const Radio = ({ on }: { on: boolean }) => (
	<View style={[styles.radio, on && styles.radioOn]}>
		{on ? <Check size={13} strokeWidth={3.2} color={color.primaryForeground} /> : null}
	</View>
);

/** A chip after a label: why it's grayed, with a lock, or a plain mark. */
const Chip = ({ text, locked }: { text: string; locked: boolean }) => (
	<View style={[styles.chip, !locked && styles.chipMark]}>
		{locked ? <Lock size={11} strokeWidth={2.4} color={color.secondaryForeground} /> : null}
		<Text style={[styles.chipText, !locked && styles.chipMarkText]}>{text}</Text>
	</View>
);

const Row = ({ choice, first }: { choice: Choice; first: boolean }) => {
	const Icon = choice.icon ? ICON[choice.icon] : null;
	const radio = choice.checked !== undefined;
	const disabled = Boolean(choice.disabled);
	return (
		<Pressable
			accessibilityRole={radio ? "radio" : "button"}
			accessibilityState={radio ? { disabled, checked: choice.checked } : { disabled }}
			disabled={disabled}
			onPress={() => choose(choice)}
			style={({ pressed }) => [styles.row, pressed && styles.pressed]}
		>
			{first ? null : (
				<View style={[styles.divider, { left: Icon || radio ? DIVIDER_INSET : 14 }]} />
			)}
			<View style={[styles.rowBody, disabled && styles.off]}>
				{radio ? (
					<Radio on={Boolean(choice.checked)} />
				) : Icon ? (
					<Icon
						size={18}
						strokeWidth={1.9}
						color={choice.destructive ? color.destructive : color.mutedForeground}
					/>
				) : null}
				<View style={styles.words}>
					<View style={styles.labelLine}>
						<Text
							style={[
								styles.label,
								radio && styles.labelRadio,
								choice.destructive && styles.destructive,
							]}
						>
							{choice.label}
						</Text>
						{choice.note ? <Chip text={choice.note} locked={disabled} /> : null}
					</View>
					{choice.detail ? <Text style={styles.detail}>{choice.detail}</Text> : null}
				</View>
				{choice.count !== undefined ? (
					<View style={styles.count}>
						<Text style={styles.countText}>{choice.count}</Text>
					</View>
				) : null}
				{choice.value ? (
					<Text numberOfLines={1} style={styles.value}>
						{choice.value}
					</Text>
				) : null}
				{choice.page ? (
					<ChevronRight size={15} strokeWidth={2.2} color={color.subtleForeground} />
				) : null}
			</View>
		</Pressable>
	);
};

const Tile = ({ choice }: { choice: Choice }) => {
	const Icon = choice.icon ? ICON[choice.icon] : null;
	const disabled = Boolean(choice.disabled);
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityState={{ disabled }}
			disabled={disabled}
			onPress={() => choose(choice)}
			style={({ pressed }) => [
				styles.tile,
				pressed && styles.pressed,
				disabled && styles.off,
			]}
		>
			{Icon ? <Icon size={20} strokeWidth={1.9} color={color.foreground} /> : null}
			<Text numberOfLines={2} style={styles.tileText}>
				{choice.label}
			</Text>
		</Pressable>
	);
};

const Section = ({ section }: { section: SheetSection }) => {
	if (!section.choices.length) return null;
	const radios = section.choices.some((choice) => choice.checked !== undefined);
	return (
		<View style={styles.section}>
			{section.title ? (
				<Text accessibilityRole="header" style={styles.sectionTitle}>
					{section.title}
				</Text>
			) : null}
			<View accessibilityRole={radios ? "radiogroup" : undefined} style={styles.group}>
				{section.choices.map((choice, index) => (
					// A page is fixed while it shows, so a choice's place is its key.
					<Row key={index} choice={choice} first={index === 0} />
				))}
			</View>
		</View>
	);
};

/** A page's tiles, groups and footer, sliding in from the side it came from. */
const PageBody = ({ page, from, reduce }: { page: SheetPage; from: number; reduce: boolean }) => {
	const [enter] = useState(() => new Animated.Value(reduce ? 0 : from));
	useLayoutEffect(() => {
		if (reduce || from === 0) return;
		Animated.timing(enter, {
			toValue: 0,
			duration: 200,
			easing: Easing.out(Easing.cubic),
			useNativeDriver: true,
		}).start();
	}, [enter, from, reduce]);
	const motion = {
		opacity: enter.interpolate({ inputRange: [-1, 0, 1], outputRange: [0, 1, 0] }),
		transform: [
			{ translateX: enter.interpolate({ inputRange: [-1, 1], outputRange: [-28, 28] }) },
		],
	};
	return (
		<Animated.View style={motion}>
			{page.tiles?.length ? (
				<View style={styles.tiles}>
					{page.tiles.map((tile, index) => (
						<Tile key={index} choice={tile} />
					))}
				</View>
			) : null}
			{page.sections.map((section, index) => (
				<Section key={index} section={section} />
			))}
			{page.footer ? <Text style={styles.footer}>{page.footer}</Text> : null}
		</Animated.View>
	);
};

const SheetPanel = ({
	pages,
	lift,
	reduce,
}: {
	pages: readonly SheetPage[];
	lift: Animated.Value;
	reduce: boolean;
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const { height } = useWindowDimensions();
	const [drag] = useState(() => new Animated.Value(0));
	const shift = useMemo(() => Animated.add(lift, drag), [lift, drag]);
	const page = pages[pages.length - 1]!;
	const depth = pages.length;
	// Which way the page slid in: from the right going deeper, the left back.
	// It's settled while rendering, as a change of page comes in, so the new
	// page starts on the side it comes from.
	const [seen, setSeen] = useState({ depth, from: 0 });
	const from = seen.depth === depth ? seen.from : depth > seen.depth ? 1 : -1;
	if (seen.depth !== depth) setSeen({ depth, from });
	const swipe = useMemo(
		() =>
			PanResponder.create({
				onMoveShouldSetPanResponder: (_, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
				onPanResponderMove: (_, g) => drag.setValue(Math.max(0, g.dy)),
				onPanResponderRelease: (_, g) => {
					if (g.dy > SWIPE_CLOSE || g.vy > SWIPE_SPEED) dismiss();
					else Animated.spring(drag, { toValue: 0, useNativeDriver: true }).start();
				},
				onPanResponderTerminate: () =>
					Animated.spring(drag, { toValue: 0, useNativeDriver: true }).start(),
			}),
		[drag]
	);
	return (
		<Animated.View
			accessibilityViewIsModal
			onAccessibilityEscape={back}
			style={[
				styles.sheet,
				{
					maxHeight: height * 0.85,
					paddingBottom: insets.bottom + 10,
					transform: [{ translateY: shift }],
				},
			]}
		>
			<View {...swipe.panHandlers}>
				<View style={styles.grab} />
				<View style={styles.head}>
					{depth > 1 ? (
						<RoundButton label={t("Back")} onPress={back}>
							<ChevronLeft
								size={15}
								strokeWidth={2.4}
								color={color.secondaryForeground}
							/>
						</RoundButton>
					) : null}
					<View style={styles.titles}>
						<Text accessibilityRole="header" numberOfLines={2} style={styles.title}>
							{page.title}
						</Text>
						{page.subtitle ? (
							<View style={styles.metaLine}>
								{page.status ? (
									<ActivityDot
										look={page.status}
										size={8}
										surface={color.card}
										decorative
									/>
								) : null}
								<Text style={styles.meta}>{page.subtitle}</Text>
							</View>
						) : null}
					</View>
					<RoundButton label={t("Close")} onPress={dismiss}>
						<X size={14} strokeWidth={2.4} color={color.mutedForeground} />
					</RoundButton>
				</View>
			</View>
			<ScrollView
				// A new page starts at its top.
				key={`${depth}:${page.title}`}
				style={styles.scroll}
				bounces={false}
				keyboardShouldPersistTaps="handled"
			>
				<PageBody page={page} from={from} reduce={reduce} />
			</ScrollView>
		</Animated.View>
	);
};

const Button = ({ label, red, onPress }: { label: string; red?: boolean; onPress: () => void }) => (
	<Pressable
		accessibilityRole="button"
		onPress={onPress}
		style={({ pressed }) => [
			styles.button,
			red ? styles.buttonRed : styles.buttonPlain,
			pressed && styles.buttonPressed,
		]}
	>
		<Text numberOfLines={2} style={[styles.buttonText, red && styles.buttonRedText]}>
			{label}
		</Text>
	</Pressable>
);

/** A card's box to tick, with what ticking it means. */
const TickRow = ({ box, ticked }: { box: CardBox; ticked: boolean }) => (
	<Pressable
		accessibilityRole="checkbox"
		accessibilityState={{ checked: ticked }}
		accessibilityLabel={box.label}
		accessibilityHint={box.detail}
		onPress={() => {
			void Haptics.selectionAsync();
			tick();
		}}
		style={({ pressed }) => [styles.box, pressed && styles.pressed]}
	>
		<Radio on={ticked} />
		<View style={styles.words}>
			<Text style={styles.label}>{box.label}</Text>
			<Text style={styles.detail}>{box.detail}</Text>
		</View>
	</Pressable>
);

const CardPanel = ({
	card,
	ticked,
	lift,
}: {
	card: ConfirmCard;
	ticked: boolean;
	lift: Animated.Value;
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const { height } = useWindowDimensions();
	const Icon = ICON[card.icon];
	return (
		<Animated.View
			accessibilityViewIsModal
			onAccessibilityEscape={dismiss}
			style={[
				styles.card,
				{ bottom: Math.max(insets.bottom, 10), transform: [{ translateY: lift }] },
			]}
		>
			<View style={styles.cardIcon}>
				<Icon size={24} strokeWidth={1.9} color={color.destructive} />
			</View>
			<Text accessibilityRole="header" style={styles.cardTitle}>
				{card.title}
			</Text>
			{card.detail ? (
				<ScrollView style={[styles.cardBody, { maxHeight: height * 0.4 }]} bounces={false}>
					<Text style={styles.cardDetail}>{card.detail}</Text>
					{card.lines ? (
						<View style={styles.cardLines}>
							<LineList label={card.lines.label} items={card.lines.items} />
							<Text style={styles.detail}>{card.lines.note}</Text>
						</View>
					) : null}
				</ScrollView>
			) : null}
			{card.box ? <TickRow box={card.box} ticked={ticked} /> : null}
			<View style={styles.cardButtons}>
				{card.other === undefined ? (
					<>
						<Button red label={card.action} onPress={() => press("action")} />
						<Button label={t("Cancel")} onPress={dismiss} />
					</>
				) : (
					// Two answers side by side, neither of them Cancel.
					<View style={styles.pair}>
						<View style={styles.half}>
							<Button label={card.other} onPress={() => press("other")} />
						</View>
						<View style={styles.half}>
							<Button red label={card.action} onPress={() => press("action")} />
						</View>
					</View>
				)}
			</View>
		</Animated.View>
	);
};

/** One sheet or card from the moment it's asked until it has slid away. */
const Stage = ({ showing, open, reduce }: { showing: Showing; open: boolean; reduce: boolean }) => {
	const { height } = useWindowDimensions();
	const [fade] = useState(() => new Animated.Value(0));
	const [slide] = useState(() => new Animated.Value(reduce ? 0 : height));
	useEffect(() => {
		const id = showing.id;
		const ease = open ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic);
		const motion = Animated.parallel([
			Animated.timing(fade, {
				toValue: open ? 1 : 0,
				duration: open ? 220 : 180,
				useNativeDriver: true,
			}),
			Animated.timing(slide, {
				toValue: open || reduce ? 0 : height,
				duration: reduce ? 0 : open ? 280 : 220,
				easing: ease,
				useNativeDriver: true,
			}),
		]);
		motion.start(() => {
			// Only the sheet that slid away is closed: one asked meanwhile has
			// taken its place and closed it already.
			if (!open && sheetState.getState().showing?.id === id) closed();
		});
		return () => motion.stop();
		// The motion starts on open and on close, not on a turn of the phone.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);
	return (
		<View style={StyleSheet.absoluteFill}>
			<Animated.View style={[StyleSheet.absoluteFill, styles.scrim, { opacity: fade }]}>
				<Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={dismiss} />
			</Animated.View>
			<Animated.View
				pointerEvents="box-none"
				style={[StyleSheet.absoluteFill, reduce && { opacity: fade }]}
			>
				{showing.kind === "sheet" ? (
					<SheetPanel pages={showing.pages} lift={slide} reduce={reduce} />
				) : (
					<CardPanel card={showing.card} ticked={showing.ticked} lift={slide} />
				)}
			</Animated.View>
		</View>
	);
};

/** Where the sheet draws: over the whole window on iOS, in a dialog on Android. */
const Layer = ({ children }: { children: ReactNode }) =>
	Platform.OS === "ios" ? (
		<FullWindowOverlay unstable_accessibilityContainerViewIsModal>{children}</FullWindowOverlay>
	) : (
		<Modal
			visible
			transparent
			animationType="none"
			statusBarTranslucent
			navigationBarTranslucent
			onRequestClose={back}
		>
			{children}
		</Modal>
	);

/** The sheet or card, while one is asked. */
export const ChooseSheet = () => {
	const showing = useStore(sheetState, (s) => s.showing);
	const open = useStore(sheetState, (s) => s.open);
	const reduce = useReduceMotion();
	const id = showing?.id;
	useEffect(() => {
		// The keyboard sits over every layer, so it goes before the sheet comes.
		if (id !== undefined) Keyboard.dismiss();
	}, [id]);
	if (!showing) return null;
	return (
		// A new sheet gets a new layer, which iOS adds over whatever was
		// presented since the last one.
		<Layer key={showing.id}>
			<Stage showing={showing} open={open} reduce={reduce} />
		</Layer>
	);
};

const styles = StyleSheet.create({
	scrim: { backgroundColor: "rgba(0, 0, 0, 0.55)" },
	sheet: {
		position: "absolute",
		left: 0,
		right: 0,
		bottom: 0,
		paddingTop: 8,
		paddingHorizontal: 14,
		borderTopLeftRadius: SHEET_RADIUS,
		borderTopRightRadius: SHEET_RADIUS,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
	},
	grab: {
		alignSelf: "center",
		width: 38,
		height: 5,
		borderRadius: 3,
		marginBottom: 12,
		backgroundColor: color.input,
	},
	head: {
		flexDirection: "row",
		alignItems: "center",
		gap: 12,
		paddingHorizontal: 2,
		paddingBottom: 14,
	},
	titles: { flex: 1, minWidth: 0 },
	title: { color: color.foregroundStrong, fontSize: TITLE_SIZE, fontWeight: "600" },
	metaLine: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 3 },
	meta: { flexShrink: 1, color: color.mutedForeground, fontSize: size.small, lineHeight: 18 },
	round: {
		width: 30,
		height: 30,
		borderRadius: 15,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: color.secondary,
	},
	roundPressed: { backgroundColor: color.track },
	scroll: { flexGrow: 0, flexShrink: 1 },
	tiles: { flexDirection: "row", gap: 8, marginBottom: 14 },
	tile: {
		flex: 1,
		minHeight: 68,
		paddingHorizontal: 4,
		paddingVertical: 10,
		alignItems: "center",
		justifyContent: "center",
		gap: 7,
		borderRadius: GROUP_RADIUS,
		backgroundColor: color.secondary,
	},
	tileText: { color: color.secondaryForeground, fontSize: size.meta, textAlign: "center" },
	section: { marginBottom: 12 },
	sectionTitle: {
		paddingHorizontal: 4,
		paddingTop: 4,
		paddingBottom: 7,
		color: color.subtleForeground,
		fontSize: size.meta,
		fontWeight: "600",
		letterSpacing: 0.5,
		textTransform: "uppercase",
	},
	group: { borderRadius: GROUP_RADIUS, overflow: "hidden", backgroundColor: color.secondary },
	row: { minHeight: ROW_HEIGHT, justifyContent: "center" },
	rowBody: {
		flexDirection: "row",
		alignItems: "center",
		gap: 12,
		paddingHorizontal: 14,
		paddingVertical: 11,
	},
	divider: {
		position: "absolute",
		top: 0,
		right: 0,
		height: StyleSheet.hairlineWidth,
		backgroundColor: color.border,
	},
	pressed: { backgroundColor: color.track },
	off: { opacity: 0.45 },
	words: { flex: 1, minWidth: 0 },
	labelLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7 },
	label: { color: color.foreground, fontSize: size.heading },
	labelRadio: { fontWeight: "500" },
	destructive: { color: color.destructive },
	detail: { marginTop: 3, color: color.mutedForeground, fontSize: size.small, lineHeight: 18 },
	value: { maxWidth: "45%", color: color.mutedForeground, fontSize: size.body },
	count: {
		minWidth: 22,
		height: 22,
		paddingHorizontal: 7,
		borderRadius: 11,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: color.track,
	},
	countText: { color: color.secondaryForeground, fontSize: size.meta },
	radio: {
		width: 22,
		height: 22,
		borderRadius: 11,
		borderWidth: 2,
		borderColor: color.input,
		alignItems: "center",
		justifyContent: "center",
	},
	radioOn: { borderColor: color.primary, backgroundColor: color.primary },
	chip: {
		flexDirection: "row",
		alignItems: "center",
		gap: 4,
		paddingHorizontal: 7,
		paddingVertical: 3,
		borderRadius: 6,
		backgroundColor: color.track,
	},
	chipMark: { backgroundColor: tint(color.primary, 0.14) },
	chipText: { color: color.secondaryForeground, fontSize: size.pill, fontWeight: "600" },
	chipMarkText: { color: color.primary },
	footer: {
		paddingHorizontal: 4,
		paddingBottom: 4,
		color: color.mutedForeground,
		fontSize: size.meta,
		lineHeight: 18,
	},
	card: {
		position: "absolute",
		left: 10,
		right: 10,
		paddingTop: 24,
		paddingHorizontal: 16,
		paddingBottom: 16,
		alignItems: "center",
		borderRadius: CARD_RADIUS,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.border,
		backgroundColor: color.card,
		shadowColor: "#000",
		shadowOpacity: 0.5,
		shadowRadius: 30,
		shadowOffset: { width: 0, height: 20 },
		elevation: 12,
	},
	cardIcon: {
		width: 52,
		height: 52,
		borderRadius: 26,
		alignItems: "center",
		justifyContent: "center",
		marginBottom: 14,
		backgroundColor: tint(color.destructive, 0.13),
	},
	cardTitle: {
		marginHorizontal: 8,
		marginBottom: 8,
		color: color.foregroundStrong,
		fontSize: TITLE_SIZE,
		fontWeight: "600",
		lineHeight: 23,
		textAlign: "center",
	},
	cardDetail: {
		marginHorizontal: 10,
		color: color.mutedForeground,
		fontSize: size.body,
		lineHeight: 20,
		textAlign: "center",
	},
	cardBody: { alignSelf: "stretch", flexGrow: 0 },
	cardLines: { marginTop: 14, gap: 6 },
	box: {
		alignSelf: "stretch",
		flexDirection: "row",
		alignItems: "flex-start",
		gap: 12,
		marginTop: 18,
		paddingHorizontal: 14,
		paddingVertical: 12,
		borderRadius: GROUP_RADIUS,
		backgroundColor: color.secondary,
	},
	cardButtons: { alignSelf: "stretch", gap: 8, marginTop: 20 },
	pair: { flexDirection: "row", gap: 8 },
	half: { flex: 1 },
	button: {
		minHeight: 52,
		paddingHorizontal: 12,
		paddingVertical: 8,
		borderRadius: BUTTON_RADIUS,
		alignItems: "center",
		justifyContent: "center",
	},
	buttonRed: { backgroundColor: color.destructive },
	buttonPlain: { backgroundColor: color.secondary },
	buttonPressed: { opacity: 0.8 },
	buttonText: {
		color: color.foreground,
		fontSize: size.heading + 1,
		fontWeight: "600",
		textAlign: "center",
	},
	buttonRedText: { color: color.canvas },
});
