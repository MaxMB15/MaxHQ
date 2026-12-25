// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The dispatcher on the home screen: a bar at the foot with a box to ask
// in, and a sheet that slides up over the list with the conversation, the
// plan it hands back and how the plan went. The paperclip adds photos,
// videos and files, which go along to the agents it starts and messages, as each item
// of a plan shows. A swipe up on the bar or a tap
// on its grabber opens the sheet, a swipe down on either closes it. Nothing
// in a plan runs until you confirm it. The dispatcher runs on the Mac, so
// the bar says why it can't take a request while that Mac is out of reach.
// The sheet follows its end as an agent's feed does: scrolled up, it stays
// where you read until you go back with Latest, or ask or confirm something.

import { t, useI18n } from "@maxhq/shared/i18n";

import { useIsFocused } from "@react-navigation/native";
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
	Animated,
	FlatList,
	Image,
	Keyboard,
	LayoutAnimation,
	PanResponder,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	type TextInputInstance,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";

import { previewOf } from "@maxhq/shared/agent-view/pictures";
import { isVideo } from "@maxhq/shared/agent-view/viewer-files";
import type {
	Agent,
	AgentId,
	AttachmentRef,
	DeviceId,
	Plan,
	TimelineItem,
} from "@maxhq/shared/bindings";
import { imageNote } from "@maxhq/shared/composer/images";
import {
	createStaging,
	factsOfStaged,
	type StagedFile,
	stagedFiles,
	type Staging,
	takesFiles,
} from "@maxhq/shared/composer/staging";
import { isAction } from "@maxhq/shared/actions/actions";
import { useShownLately } from "@maxhq/shared/data/shown-lately";
import {
	CONFIRM_HINT,
	inConversation,
	isWorking,
	noConversationHint,
	WAITING_HINT,
	WORKING_HINT,
} from "@maxhq/shared/dispatch/conversation";
import { readyRequest, takesDispatcherFiles } from "@maxhq/shared/dispatch/files";
import { FIELD_LINES, fieldMaxHeight } from "@maxhq/shared/dispatch/field";
import {
	ask,
	confirm,
	dismiss,
	type DispatchFlow,
	dispatchFlowOf,
	type DispatchState,
	draftFileKeys,
	type PlanRun,
	setDraft,
	setLoose,
	startOver,
} from "@maxhq/shared/dispatch/flow";
import {
	dispatcherTitle,
	itemLines,
	itemPhrase,
	planHold,
	planSummary,
	resultRows,
	resultsTitle,
	stepFiles,
	stepHold,
} from "@maxhq/shared/dispatch/plan";
import { ANY_PLACE, draftOf, takesAnswerPills } from "@maxhq/shared/pills/answer";
import { type Draft, fileNumbers, withFilesAfter } from "@maxhq/shared/pills/draft";
import { fileLabel } from "@maxhq/shared/pills/label";
import { sentence } from "@maxhq/shared/status/format";
import { feedIndexOf, type FeedRow, rowsSince } from "@maxhq/shared/timeline/output";
import { useTimeline } from "@maxhq/shared/timeline/use-timeline";
import { attentionOf, deviceName, modelsOf } from "@maxhq/shared/view/select";

import { useBackPress } from "../../platform/back";
import { shownDispatcher } from "../../push/PushSetup";
import { type Services, useServices, useSteadyView, useView } from "../../services";
import { color, radius, size, tint, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { FieldInSight } from "../../ui/FieldInSight";
import { File as FileGlyph, Film } from "../../ui/glyphs";
import { Chevron } from "../../ui/Icon";
import { useReduceMotion } from "../../ui/motion";
import { FeedProvider, useFeedRows } from "../agent/feed-context";
import { useFeedFollow } from "../agent/FeedFollow";
import { FeedItem } from "../agent/FeedRow";
import { Latest } from "../agent/Latest";
import { ActionEventCard } from "../attention/ActionCard";
import { AttentionCard } from "../attention/AttentionCard";
import { AttachClip, AttachStrip } from "../composer/AttachStrip";
import { useAttach } from "../composer/choose-files";
import { useTypedField } from "../composer/typed-field";
import { promptOfEvent } from "../attention/prompt";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { NEEDS_SWITCH } from "../phone/switch-line";
import { useLingerMs } from "../settings/linger-pref";
import { ASK_PLACEHOLDER, type DispatcherBar, dispatcherBar, resultLine, sheetOpens } from "./bar";
import { dispatcherPrefs } from "./prefs";
import { onTheComputer, tc } from "../macs/wording";

/** The files of what you're writing to each device's dispatcher, kept as the draft is. */
const stagings = new WeakMap<DispatchFlow, Map<DeviceId, Staging>>();

const filesOf = (services: Services, flow: DispatchFlow, device: DeviceId): Staging => {
	let mine = stagings.get(flow);
	if (!mine) {
		mine = new Map();
		stagings.set(flow, mine);
	}
	let files = mine.get(device);
	if (!files) {
		files = createStaging(services.source, device, null);
		mine.set(device, files);
	}
	return files;
};

// The swipe rows' spring, so the sheet moves as they do.
const SPRING = { damping: 26, mass: 0.7, stiffness: 330, overshootClamping: true };
// How much of the list shows over the open sheet.
const SHEET_TOP = 28;

// The sheet's slide, kept outside React as the swipe rows' is: how far up it
// is from 0 to 1, whether it's open, and the drag that moves it.
const createSlide = () => {
	const up = new Animated.Value(0);
	let open = false;
	let height = 0;
	let reduce = false;
	let from = 0;
	let settle: (open: boolean) => void = () => {};
	let show: (live: boolean) => void = () => {};
	const go = (to: boolean) => {
		open = to;
		if (to) show(true);
		const done = () => {
			if (!open) show(false);
		};
		if (reduce) {
			up.setValue(to ? 1 : 0);
			done();
			return;
		}
		Animated.spring(up, { toValue: to ? 1 : 0, useNativeDriver: true, ...SPRING }).start(
			({ finished }) => {
				if (finished) done();
			}
		);
	};
	const pan = PanResponder.create({
		onMoveShouldSetPanResponder: (_, g) =>
			height > 0 && Math.abs(g.dy) > 8 && Math.abs(g.dy) > Math.abs(g.dx) * 1.5,
		onPanResponderGrant: () => {
			up.stopAnimation();
			from = open ? 1 : 0;
			show(true);
		},
		onPanResponderMove: (_, g) => up.setValue(Math.min(1, Math.max(0, from - g.dy / height))),
		onPanResponderRelease: (_, g) => {
			const to = sheetOpens(open, g.dy, g.vy, height);
			go(to);
			settle(to);
		},
		onPanResponderTerminate: () => go(open),
	});
	return {
		up,
		pan,
		go,
		isOpen: () => open,
		set: (to: {
			height: number;
			reduce: boolean;
			settle: (open: boolean) => void;
			show: (live: boolean) => void;
		}) => {
			({ height, reduce, settle, show } = to);
		},
	};
};

/**
 * The list in `children`, with the sheet over it and the bar under it.
 * `onOpenAgent` opens the screen of an agent a plan started.
 */
export const Dispatcher = ({
	children,
	onOpenAgent,
}: {
	children: ReactNode;
	onOpenAgent: (agent: AgentId) => void;
}) => {
	const { t } = useI18n();

	const services = useServices();
	const flow = dispatchFlowOf(services.source);
	const state = useStore(flow.store);
	const prefs = useStore(dispatcherPrefs);
	const view = useSteadyView();
	const [open, setOpen] = useState(false);
	// Whether the sheet is on screen: open, dragged, or sliding shut.
	const [live, setLive] = useState(false);
	const [height, setHeight] = useState(0);
	const reduce = useReduceMotion();
	const [slide] = useState(createSlide);
	useEffect(
		() => slide.set({ height, reduce, settle: setOpen, show: setLive }),
		[slide, height, reduce]
	);
	const bar = dispatcherBar(view, state, prefs, open);
	const { device } = bar.reach;
	const takes = takesDispatcherFiles(view, device);
	const files = useMemo(
		() => (device !== null && takes ? filesOf(services, flow, device) : null),
		[device, flow, services, takes]
	);
	const insets = useSafeAreaInsets();

	// The open sheet's conversation counts as watched while this screen is
	// in front, which keeps its CLI from its idle release.
	const focused = useIsFocused();
	const watched = open && focused ? (bar.talking?.id ?? null) : null;
	useEffect(() => shownDispatcher.setState({ agent: watched }), [watched]);
	useEffect(() => () => shownDispatcher.setState({ agent: null }), []);

	useEffect(() => {
		if (slide.isOpen() !== open) slide.go(open);
	}, [slide, open]);

	// Android's back closes the sheet first.
	useBackPress(open, () => setOpen(false));

	const send = () => {
		if (!bar.canSend) return;
		Keyboard.dismiss();
		setOpen(true);
		const pills = device !== null && takesAnswerPills(view, device);
		const ready =
			device !== null && files !== null
				? (draft: Draft) =>
						readyRequest(
							{
								source: services.source,
								view: () => services.view.getState().view,
								device,
								files: stagedFiles(files),
							},
							draft
						)
				: undefined;
		void ask(flow, { device, account: bar.reach.account?.id ?? null, pills, ready });
	};

	const openAgent = (agent: AgentId) => {
		setOpen(false);
		onOpenAgent(agent);
	};

	const translateY = useMemo(
		() => slide.up.interpolate({ inputRange: [0, 1], outputRange: [height, 0] }),
		[slide, height]
	);

	return (
		<>
			<View style={styles.body} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
				{children}
				{live ? (
					<>
						<Animated.View
							style={[
								StyleSheet.absoluteFill,
								styles.scrim,
								{ opacity: slide.up, pointerEvents: open ? "auto" : "none" },
							]}
						>
							<Pressable
								accessibilityLabel={t("Close the dispatcher")}
								onPress={() => setOpen(false)}
								style={StyleSheet.absoluteFill}
							/>
						</Animated.View>
						<Animated.View
							accessibilityLabel={t("Dispatcher")}
							style={[styles.sheet, { transform: [{ translateY }] }]}
						>
							<Sheet
								flow={flow}
								bar={bar}
								handle={slide.pan.panHandlers}
								onOpenAgent={openAgent}
							/>
						</Animated.View>
					</>
				) : null}
			</View>
			<View
				style={[styles.foot, { paddingBottom: insets.bottom }]}
				{...slide.pan.panHandlers}
			>
				<Pressable
					accessibilityRole="button"
					accessibilityLabel={open ? t("Close the dispatcher") : t("Open the dispatcher")}
					accessibilityState={{ expanded: open }}
					onPress={() => setOpen((o) => !o)}
					style={styles.grab}
				>
					<View style={styles.handle} />
					{!open && bar.status ? (
						<Text style={styles.status} numberOfLines={1}>
							{bar.status}
						</Text>
					) : null}
				</Pressable>
				{bar.shows === "bar" ? (
					<Box flow={flow} state={state} files={files} bar={bar} onSend={send} />
				) : null}
			</View>
		</>
	);
};

/** A line of the box, and the space above and below its text. */
const LINE_HEIGHT = 20;
const FIELD_PADDING = 8;

const NO_STAGED: readonly StagedFile[] = [];
const noChanges = () => () => {};

/** The files staged in `staging`, as they change, or none without one. */
const useStaged = (staging: Staging | null): readonly StagedFile[] =>
	useSyncExternalStore(
		staging?.subscribe ?? noChanges,
		() => staging?.getState().files ?? NO_STAGED
	);

/** The photos, videos and files you added, over the box, and what your model does with a picture. */
const Attached = ({
	flow,
	state,
	files,
	bar,
	onStopWaiting,
}: {
	flow: DispatchFlow;
	state: DispatchState;
	files: readonly StagedFile[];
	bar: DispatcherBar;
	/** Stops waiting for what you picked and is still on its way, or null. */
	onStopWaiting: (() => void) | null;
}) => {
	const view = useView((s) => s.view);
	const { loose, busy } = state;
	const { account } = bar.reach;
	const whole = withFilesAfter(draftOf(state).segments, loose);
	const factsOf = (key: string) => {
		const file = files.find((each) => each.key === key);
		return file && factsOfStaged(file);
	};
	const mine = new Set(draftFileKeys(state));
	const picture = files.some(
		(file) => mine.has(file.key) && factsOfStaged(file).kind === "image"
	);
	const note = picture
		? imageNote(account, bar.talking?.model ?? null, modelsOf(view, account))
		: null;
	return (
		<>
			<AttachStrip
				files={loose.flatMap((key) => files.find((file) => file.key === key) ?? [])}
				numbers={fileNumbers(whole, factsOf)}
				disabled={busy}
				onRemove={(key) =>
					setLoose(
						flow,
						flow.store.getState().loose.filter((each) => each !== key)
					)
				}
				onStopWaiting={onStopWaiting}
			/>
			{note ? <Text style={styles.hint}>{note}</Text> : null}
		</>
	);
};

/**
 * The box to ask in, or why the dispatcher can't take a request now. While
 * you type in it, it shows the whole draft and grows to a few lines before
 * it scrolls; otherwise it keeps to one line. Return sends. The files you
 * add show in a strip above it, as in an agent's box.
 */
const Box = ({
	flow,
	state,
	files,
	bar,
	onSend,
}: {
	flow: DispatchFlow;
	state: DispatchState;
	/** The draft's files, or null when the dispatcher takes none. */
	files: Staging | null;
	bar: DispatcherBar;
	onSend: () => void;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const { text, refs, loose, busy } = state;
	const staged = useStaged(files);
	/** Why a file you picked stayed out. */
	const [failure, setFailure] = useState<string | null>(null);
	// A file goes once nothing in the draft names it, as after a send.
	useEffect(() => {
		files?.getState().keepOnly(new Set(draftFileKeys({ text, refs, loose })));
	}, [files, loose, refs, text]);
	const { device } = bar.reach;
	const attach = useAttach({
		staging: files,
		uploads: () => device !== null && takesFiles(services.view.getState().view, device),
		onAdded: (added) => setLoose(flow, [...flow.store.getState().loose, ...added]),
		onFailure: setFailure,
	});
	// What you picked and is still on its way goes with the request.
	const send = () => {
		if (!attach.going) onSend();
	};
	// `@` names an agent, as in the desktop's box.
	const input = useRef<TextInputInstance>(null);
	const field = useTypedField({
		ref: input,
		text,
		refs,
		onChange: (typed) => setDraft(flow, typed.text, typed.refs),
		place: ANY_PLACE,
		device: bar.reach.device,
		files,
		projects: true,
	});

	const { off } = bar.reach;
	const [focused, setFocused] = useState(false);
	const reduce = useReduceMotion();
	const focus = (on: boolean) => {
		if (!reduce) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
		setFocused(on);
	};
	return (
		<>
			{field.menu}
			{failure ? (
				<Text accessibilityRole="alert" style={styles.note}>
					{failure}
				</Text>
			) : null}
			{files ? (
				<Attached
					flow={flow}
					state={state}
					files={staged}
					bar={bar}
					onStopWaiting={attach.onStopWaiting}
				/>
			) : null}
			<View
				style={[styles.box, focused && styles.boxFocused]}
				accessibilityState={{ disabled: off !== null }}
			>
				{!off && files ? (
					<AttachClip disabled={busy || attach.going} onPress={attach.open} />
				) : null}
				{off ? (
					<Text style={styles.off} numberOfLines={2}>
						{off}
					</Text>
				) : (
					<TextInput
						ref={input}
						style={[styles.input, focused ? styles.inputOpen : styles.inputShut]}
						onChangeText={field.input.onChangeText}
						onSelectionChange={field.input.onSelectionChange}
						onSubmitEditing={send}
						onFocus={() => focus(true)}
						onBlur={() => focus(false)}
						multiline
						scrollEnabled={focused}
						submitBehavior="submit"
						returnKeyType="send"
						spellCheck
						autoCorrect
						placeholder={t(ASK_PLACEHOLDER)}
						placeholderTextColor={color.subtleForeground}
						accessibilityLabel={t("Ask the dispatcher")}
					>
						{field.input.children}
					</TextInput>
				)}
				<Button
					label={t("Send")}
					tone="primary"
					small
					disabled={!bar.canSend || attach.going}
					onPress={send}
				/>
			</View>
		</>
	);
};

/** The sheet: its title, the conversation, and the plan or how it went. */
const Sheet = ({
	flow,
	bar,
	handle,
	onOpenAgent,
}: {
	flow: DispatchFlow;
	bar: DispatcherBar;
	handle: ReturnType<typeof createSlide>["pan"]["panHandlers"];
	onOpenAgent: (agent: AgentId) => void;
}) => {
	const { t } = useI18n();

	const { busy, waiting, note, ran } = useStore(flow.store);
	const { talking, plan, reach } = bar;
	// Under another screen, the conversation lets its feed go a while after
	// it was hidden, as an agent's screen does, and opens it again when it
	// shows. It keeps the feed while the dispatcher works on a request.
	const kept = useShownLately(useIsFocused() || busy, useLingerMs());
	const device = useView((s) =>
		reach.device ? deviceName(s.view, reach.device) : tc("the Mac")
	);
	const servers = useView((s) => s.view.tables.model_server);
	const blocked = busy || reach.off !== null;
	// The Mac's maxd refuses a phone's confirm of some steps unless it lets
	// this phone do everything, and of a permission always.
	const lets = useLetsPhone(reach.device);
	const held = plan ? planHold(plan, lets) : null;

	const outcome = (stop: () => void) => (
		<>
			{waiting ? (
				<Text accessibilityLiveRegion="polite" style={styles.hint}>
					{t(WAITING_HINT)}
				</Text>
			) : null}
			{ran ? (
				<Results run={ran} onOpenAgent={onOpenAgent} />
			) : plan ? (
				<PlanItems key={plan.id} plan={plan} lets={lets} onOpen={stop} />
			) : null}
			{note ? (
				<Text accessibilityRole="alert" style={styles.note}>
					{note}
				</Text>
			) : null}
		</>
	);

	return (
		<>
			<View {...handle} style={styles.top}>
				<View style={styles.handle} />
				<View style={styles.head}>
					<Text style={styles.title} numberOfLines={1}>
						{dispatcherTitle(reach.account, servers)}
					</Text>
					<Button
						label={t("New conversation")}
						tone="link"
						small
						disabled={busy || talking === undefined}
						onPress={() => startOver(flow)}
					/>
				</View>
			</View>
			{talking ? (
				kept && (
					<Conversation key={talking.id} agent={talking} device={device} busy={busy}>
						{outcome}
					</Conversation>
				)
			) : (
				<ScrollView
					contentContainerStyle={styles.content}
					keyboardShouldPersistTaps="handled"
				>
					{waiting ? null : <Text style={styles.hint}>{noConversationHint(busy)}</Text>}
					{outcome(() => {})}
				</ScrollView>
			)}
			{!ran && plan ? (
				<View style={styles.actions}>
					<Text style={styles.confirmHint}>{t(CONFIRM_HINT)}</Text>
					<Button
						label={t("Dismiss")}
						small
						disabled={blocked}
						onPress={() => void dismiss(flow, reach.device, plan)}
					/>
					<Button
						label={t("Confirm")}
						tone="primary"
						small
						disabled={blocked || held !== null}
						onPress={() => void confirm(flow, reach.device, plan)}
					/>
				</View>
			) : null}
			{!ran && held ? (
				<View style={styles.switchLine}>
					{held === "switch" ? (
						<NeedsSwitch />
					) : (
						<Text style={styles.hint}>
							{tc(
								"Only the Mac gives an agent a permission. Confirm this plan there."
							)}
						</Text>
					)}
				</View>
			) : null}
		</>
	);
};

const toggled = (set: ReadonlySet<number>, index: number): Set<number> => {
	const next = new Set(set);
	if (!next.delete(index)) next.add(index);
	return next;
};

/** What the conversation shows, with the actions the dispatcher asks you to do. */
const withActions = (item: TimelineItem): boolean => inConversation(item) || item.kind === "action";

const renderRow = ({ item: row }: { item: FeedRow }) => <FeedItem id={row.id} gap={row.gap} />;

/**
 * What was said and asked, with each question answered in place, and under
 * it what `children` draws, which calls `stop` before something in it opens.
 * Its reading and tool calls stay on the agent's own screen.
 */
const Conversation = ({
	agent,
	device,
	busy,
	children,
}: {
	agent: Agent;
	device: string;
	/** Whether something you sent is on its way, which the sheet goes to its end for. */
	busy: boolean;
	children: (stop: () => void) => ReactNode;
}) => {
	const { source } = useServices();
	const timeline = useTimeline(source, agent.id);
	const rows = useFeedRows(timeline.store, withActions);
	const follow = useFeedFollow(rows, true);
	const { end, stop } = follow;
	useEffect(() => {
		if (busy) end();
	}, [busy, end]);
	const asking = useView((s) => attentionOf(s.view, agent));
	// The question it waits on, when the feed has no card for it yet.
	const pending = asking && feedIndexOf(rows, asking.id) < 0 ? asking : undefined;
	return (
		<FeedProvider agent={agent} device={device} store={timeline.store}>
			<FieldInSight list={follow.props.ref} style={styles.conversation}>
				<FlatList
					renderItem={renderRow}
					contentContainerStyle={styles.rows}
					keyboardShouldPersistTaps="handled"
					ListFooterComponent={
						<View style={styles.under}>
							{pending ? (
								<View key={pending.id}>
									{isAction(pending) ? (
										<ActionEventCard
											event={pending}
											agent={agent.id}
											vendor={agent.vendor}
										/>
									) : (
										<AttentionCard
											prompt={promptOfEvent(pending)}
											vendor={agent.vendor}
											place={device}
										/>
									)}
								</View>
							) : null}
							{isWorking(agent) ? (
								<Text style={styles.waiting}>{t(WORKING_HINT)}</Text>
							) : null}
							{children(stop)}
						</View>
					}
					{...follow.props}
				/>
				{follow.away ? (
					<Latest fresh={rowsSince(follow.away, rows)} onPress={() => end()} />
				) : null}
			</FieldInSight>
		</FeedProvider>
	);
};

/** The files of your request that go along with an item, each with its picture or a mark. */
const StepFiles = ({ files }: { files: readonly AttachmentRef[] }) =>
	files.length === 0 ? null : (
		<View style={styles.files}>
			{files.map((file) => {
				const preview = previewOf(file);
				const Glyph = isVideo(file) ? Film : FileGlyph;
				return (
					<View key={file.id} style={styles.file}>
						{preview ? (
							<Image
								source={{ uri: preview }}
								style={styles.fileFace}
								accessibilityIgnoresInvertColors
							/>
						) : (
							<Glyph size={12} strokeWidth={1.8} color={color.mutedForeground} />
						)}
						<Text style={styles.fileName} numberOfLines={1}>
							{fileLabel(file, undefined)}
						</Text>
					</View>
				);
			})}
		</View>
	);

/**
 * A plan waiting on you: its summary, and its items, each opening to its
 * lines. An item this phone may not confirm says why: it needs the switch,
 * unless the Mac `lets` this phone do everything, or it's the Mac's alone.
 */
const PlanItems = ({
	plan,
	lets,
	onOpen,
}: {
	plan: Plan;
	lets: boolean;
	/** Called as an item opens or closes, so the sheet stays where it is. */
	onOpen: () => void;
}) => {
	const { t } = useI18n();

	const view = useSteadyView();
	const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
	const onToggle = (index: number) => {
		onOpen();
		setOpened(toggled(opened, index));
	};
	return (
		<View style={styles.section} accessibilityLabel={t("Plan")}>
			<Text style={styles.sectionTitle}>{sentence(planSummary(view, plan))}</Text>
			{plan.items.map((item, index) => {
				const open = opened.has(index);
				const hold = stepHold(item.step, lets);
				return (
					<View key={index} style={styles.item}>
						<Pressable
							accessibilityRole="button"
							accessibilityState={{ expanded: open }}
							onPress={() => onToggle(index)}
							style={styles.itemHead}
						>
							<View style={styles.chevron}>
								<Chevron dir={open ? "down" : "right"} size={12} />
							</View>
							<View style={styles.itemText}>
								<Text style={styles.phrase}>
									{sentence(itemPhrase(view, item))}
								</Text>
								<Text style={styles.reason}>{item.reason}</Text>
								<StepFiles files={stepFiles(item.step)} />
								{hold ? (
									<Text style={styles.reason}>
										{hold === "switch" ? t(NEEDS_SWITCH) : onTheComputer()}
									</Text>
								) : null}
							</View>
						</Pressable>
						{open ? (
							<View style={styles.lines}>
								{itemLines(view, plan, index).map((line, i) => (
									<View key={`${i}:${line.label}`} style={styles.line}>
										<Text style={styles.lineLabel}>{line.label}</Text>
										<Text selectable style={styles.lineValue}>
											{line.value}
										</Text>
									</View>
								))}
							</View>
						) : null}
					</View>
				);
			})}
		</View>
	);
};

/** A plan that ran: how each item went. A tap on an agent it started opens it. */
const Results = ({ run, onOpenAgent }: { run: PlanRun; onOpenAgent: (agent: AgentId) => void }) => {
	const { t } = useI18n();

	const view = useSteadyView();
	const rows = resultRows(view, run.plan, run.results);
	return (
		<View style={styles.section} accessibilityLabel={t("Plan results")}>
			<Text style={styles.sectionTitle}>{resultsTitle(run.results)}</Text>
			{rows.map((row, index) => {
				const { agent } = row;
				const body = (
					<>
						<View style={styles.itemText}>
							<Text style={styles.phrase}>{row.phrase}</Text>
							<Text style={[styles.reason, row.failed && styles.failed]}>
								{resultLine(row)}
							</Text>
						</View>
						{agent ? <Chevron dir="right" size={12} /> : null}
					</>
				);
				return agent ? (
					<Pressable
						key={index}
						accessibilityRole="link"
						accessibilityHint={t("Opens the agent")}
						onPress={() => onOpenAgent(agent)}
						style={({ pressed }) => [
							styles.item,
							styles.result,
							pressed && styles.pressed,
						]}
					>
						{body}
					</Pressable>
				) : (
					<View key={index} style={[styles.item, styles.result]}>
						{body}
					</View>
				);
			})}
		</View>
	);
};

const styles = StyleSheet.create({
	body: { flex: 1, overflow: "hidden" },
	scrim: { backgroundColor: tint(color.canvas, 0.6) },
	sheet: {
		position: "absolute",
		top: SHEET_TOP,
		left: 0,
		right: 0,
		bottom: 0,
		borderTopLeftRadius: 14,
		borderTopRightRadius: 14,
		borderWidth: StyleSheet.hairlineWidth,
		borderBottomWidth: 0,
		borderColor: color.input,
		backgroundColor: color.card,
	},
	top: { paddingTop: 8, paddingBottom: 4, gap: 4 },
	head: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingLeft: 14,
		paddingRight: 4,
	},
	title: { flex: 1, color: color.mutedForeground, fontSize: size.meta },
	content: { paddingHorizontal: 14, paddingTop: 6, paddingBottom: 14, gap: 12 },
	conversation: { flex: 1 },
	// The rows carry their own gaps.
	rows: { paddingHorizontal: 14, paddingTop: 6, paddingBottom: 14 },
	under: { marginTop: 12, gap: 12 },
	hint: { color: color.mutedForeground, fontSize: size.meta },
	waiting: { color: color.mutedForeground, fontSize: size.meta },
	note: { color: color.errorText, fontSize: size.meta },
	section: { gap: 6 },
	sectionTitle: { color: color.foreground, fontSize: size.small, fontWeight: "600" },
	item: {
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.track,
		backgroundColor: color.subpanel,
	},
	itemHead: {
		minHeight: TOUCH,
		flexDirection: "row",
		alignItems: "flex-start",
		gap: 8,
		paddingHorizontal: 10,
		paddingVertical: 9,
	},
	chevron: { paddingTop: 3 },
	itemText: { flex: 1, minWidth: 0, gap: 2 },
	phrase: { color: color.foreground, fontSize: size.small },
	reason: { color: color.mutedForeground, fontSize: size.meta },
	failed: { color: color.errorText },
	files: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 2 },
	file: {
		flexDirection: "row",
		alignItems: "center",
		gap: 5,
		maxWidth: 200,
		paddingHorizontal: 6,
		paddingVertical: 3,
		borderRadius: radius.sm,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.card,
	},
	fileFace: { width: 16, height: 16, borderRadius: 3 },
	fileName: { flexShrink: 1, color: color.secondaryForeground, fontSize: size.tiny },
	lines: {
		gap: 6,
		paddingHorizontal: 10,
		paddingVertical: 9,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: color.border,
	},
	line: { gap: 1 },
	lineLabel: { color: color.mutedForeground, fontSize: size.tiny },
	lineValue: { color: color.foreground, fontSize: size.meta },
	result: {
		minHeight: TOUCH,
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingHorizontal: 10,
		paddingVertical: 9,
	},
	pressed: { backgroundColor: color.accent },
	actions: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingHorizontal: 14,
		paddingVertical: 8,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: color.border,
	},
	confirmHint: { flex: 1, color: color.mutedForeground, fontSize: size.tiny },
	switchLine: { paddingHorizontal: 14, paddingBottom: 8 },
	foot: {
		backgroundColor: color.background,
		borderTopWidth: StyleSheet.hairlineWidth,
		borderTopColor: color.border,
		paddingHorizontal: 10,
	},
	grab: {
		minHeight: 22,
		alignItems: "center",
		justifyContent: "center",
		gap: 3,
		paddingVertical: 6,
	},
	handle: {
		alignSelf: "center",
		width: 36,
		height: 4,
		borderRadius: 2,
		backgroundColor: color.input,
	},
	status: { color: color.mutedForeground, fontSize: size.tiny },
	box: {
		minHeight: 48,
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		marginBottom: 8,
		paddingLeft: 12,
		paddingRight: 6,
		borderRadius: 10,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.subpanel,
	},
	boxFocused: { borderColor: color.primary },
	input: {
		flex: 1,
		minHeight: LINE_HEIGHT + FIELD_PADDING * 2,
		paddingHorizontal: 0,
		paddingVertical: FIELD_PADDING,
		color: color.foreground,
		fontSize: size.body,
		lineHeight: LINE_HEIGHT,
		textAlignVertical: "top",
	},
	inputOpen: { maxHeight: fieldMaxHeight(FIELD_LINES.phone, LINE_HEIGHT, FIELD_PADDING) },
	inputShut: { maxHeight: LINE_HEIGHT + FIELD_PADDING * 2 },
	off: { flex: 1, color: color.mutedForeground, fontSize: size.small },
});
