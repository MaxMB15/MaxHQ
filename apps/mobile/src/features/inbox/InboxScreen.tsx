// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The first screen, laid out as the desktop's projects view: the cards
// devices raised about programs asking to get in, which you answer on the
// Mac, and the runs that wait for your review on GitHub, which a push
// about one scrolls to, then a box of the agents waiting on you with
// their answers, then
// the skill changes waiting for you, then the search, then the pinned
// ones, then one group per project, then one row that holds the other
// places agents ran in, then the hidden projects and the Working, snoozed and settled shelves.
// The search narrows the list by name, and under it lists the messages
// that match in every conversation. A
// project's group has a ⋯ for its menu, and opens with its Notes row, which
// opens its notes, with a plus for a new one, while it has notes or a
// connected device can take one, then its Workflows row while it has runs,
// above its agents, in the desktop's order.
// A lead's row carries its latest run as a chip that opens it. A row
// slides left to settle or snooze it where its device keeps inboxes, and a
// long press opens the rest of its menu. Select, under More, picks
// several rows for one Actions sheet. Pulling the list down tries the
// devices again. Before the phone is paired with anything, it shows how to
// pair instead. With several Macs
// each row carries its Mac's tag, or a switch on top shows one Mac at a
// time.

import { useI18n, formatNumber } from "@maxhq/shared/i18n";

import {
	type ComponentProps,
	startTransition,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	FlatList,
	KeyboardAvoidingView,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";

import type { Agent, AttentionId } from "@maxhq/shared/bindings";
import { MAX_FIND_QUERY } from "@maxhq/shared/find/search";
import { useNow } from "@maxhq/shared/lib/clock";
import { searchWords } from "@maxhq/shared/lib/words";
import { dismissStep } from "@maxhq/shared/notices/dismiss";
import { dismissedRunsText } from "@maxhq/shared/run-gates/dismiss";
import { plural } from "@maxhq/shared/status/format";
import { deviceReach } from "@maxhq/shared/status/reach";
import { changeInbox, watchAutoSettles } from "@maxhq/shared/ui/inbox-notice";
import type { MessagePlace } from "@maxhq/shared/palette/entries";
import { setProjectOwn } from "@maxhq/shared/ui/hide-project";
import { OTHER_PLACES } from "@maxhq/shared/ui/rows";
import { type Picked, togglePick, unpickDeleted } from "@maxhq/shared/ui/selection";
import type { InboxStep } from "@maxhq/shared/view/inbox-actions";
import { swipeMenu } from "@maxhq/shared/view/inbox-list";
import { deviceName } from "@maxhq/shared/view/select";

import type { ScreenProps } from "../../navigation";
import { platform } from "../../platform";
import { useBackPress } from "../../platform/back";
import { useServices, useSteadyView, useView } from "../../services";
import { color, radius, size, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { choose } from "../../ui/choose";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { ConnectionDot } from "../../ui/Dot";
import { FieldInSight } from "../../ui/FieldInSight";
import { Header, IconButton } from "../../ui/Header";
import { Chevron, Close, Gear, More, Plus, Search } from "../../ui/Icon";
import { usePullToRefresh } from "../../ui/Refresh";
import { StillCard } from "../../ui/StillCard";
import { type SwipeAction } from "../../ui/SwipeRow";
import { AdmissionCard } from "../attention/AdmissionCard";
import { FOCUS_MS, focusIndex, gateFocus, isFocused } from "../attention/run-gate-focus";
import { RunGateCard } from "../attention/RunGateCard";
import { RunReviewCard } from "../attention/RunReviewCard";
import { createRenameDialog } from "../agent/more";
import { tagOf } from "../macs/macs";
import { MacSwitch } from "../macs/MacSwitch";
import { useMacs, useMacView } from "../macs/useMacs";
import { RenameDialog } from "../agent/RenameDialog";
import { renamesOf } from "../agent/renames";
import { reachSummary } from "../devices/summary";
import { Dispatcher } from "../dispatcher/Dispatcher";
import { NewAgentPlus, newAgentAction } from "../new-agent/NewAgentPlus";
import { openNewNote } from "../notes/NotesScreen";
import { useLetsEach } from "../phone/everything";
import { pullsEntryTitle } from "../pulls/pulls";
import { SkillChanges } from "../skills/SkillChanges";
import { NodeGlyph } from "../workflow/NodeGlyph";
import { CountingQuestion } from "../counting/CountingQuestion";
import { UpdateBanners } from "../updates/UpdateBanners";
import { UsageButton } from "../usage/UsageButton";
import { Conversations } from "./Conversations";
import { CustomSnoozeHost } from "./CustomSnooze";
import { FirstRun } from "./FirstRun";
import { openInboxSheet, openSelectionSheet } from "./InboxSheet";
import { noticesOf } from "./notices";
import { useInboxPrefs } from "./prefs";
import { openHiddenProjects, openProjectMenu, takeProjectOut } from "./ProjectMenu";
import { pickSnooze } from "./SnoozeSheet";
import { letsTakeOut } from "./take-out";
import { tc } from "../macs/wording";
import { AgentRow } from "./AgentRow";
import { BAR, NoticeBar, SelectionBar } from "./Bars";
import { DISMISSED, type InboxItem, inboxItems, SETTLED } from "./items";
import { NeedsYou } from "./NeedsYou";

// How many device dots the header's button shows before it lets the count speak.
const HEADER_DOTS = 6;

const toggle = (set: ReadonlySet<string>, key: string): Set<string> => {
	const next = new Set(set);
	if (!next.delete(key)) next.add(key);
	return next;
};

// The items with a yes or a no on them.
const DECIDED: ReadonlySet<InboxItem["kind"]> = new Set(["admission", "gate", "review", "needs"]);

type CellProps = Pick<
	ComponentProps<typeof View>,
	"style" | "onFocusCapture" | "onLayout" | "children"
> & { readonly item: InboxItem };

/** The list's frame around an item. One you decide on waits for your tap after it moves. */
const Cell = ({ item, style, onFocusCapture, onLayout, children }: CellProps) => {
	const Frame = DECIDED.has(item.kind) ? StillCard : View;
	return (
		<Frame style={style} onFocusCapture={onFocusCapture} onLayout={onLayout}>
			{children}
		</Frame>
	);
};

export const InboxScreen = ({ navigation }: ScreenProps<"Inbox">) => {
	const { t } = useI18n();

	const services = useServices();
	const whole = useSteadyView();
	// Showing one Mac at a time, the list holds only that Mac's.
	const macs = useMacs();
	const view = useMacView(whole, macs);
	const lets = useLetsEach();
	const status = useView((s) => s.status);
	const now = useNow(60_000);
	const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
	const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
	const workingShelf = useInboxPrefs((prefs) => prefs.workingShelf);
	const [query, setQuery] = useState("");
	const [picked, setPicked] = useState<Picked | null>(null);
	// Android's Back ends selecting rather than leaving the app.
	useBackPress(picked !== null, () => setPicked(null));
	const notices = noticesOf(services);
	const insets = useSafeAreaInsets();
	const [dialog] = useState(() => createRenameDialog(renamesOf(services)));
	const refreshControl = usePullToRefresh(() => services.source.refreshLinks(null));
	useEffect(() => watchAutoSettles(notices), [notices]);

	const devices = useMemo(() => deviceReach(view, now), [view, now]);
	const focus = useStore(gateFocus, (state) => state.focus);
	// A push about a run you dismissed since unfolds the line it's under.
	const folded = focus !== null && view.tables.run_gate.get(focus.gate)?.dismissed === true;
	if (folded && !shown.has(DISMISSED)) setShown(new Set([...shown, DISMISSED]));
	const items = useMemo(
		() => inboxItems(view, now, closed, shown, { workingShelf, words: searchWords(query) }),
		[view, now, closed, shown, workingShelf, query]
	);
	const list = useRef<FlatList<InboxItem>>(null);
	// A push about a run that waits opened the inbox: scroll to its card,
	// and draw again once the mark fades.
	const focused = focusIndex(
		focus,
		items.map((item) => item.key)
	);
	useEffect(() => {
		if (focus === null) return;
		if (focused !== null)
			list.current?.scrollToIndex({ index: focused, viewPosition: 0, animated: true });
		const fade = setTimeout(
			() => gateFocus.setState({ focus: null }),
			Math.max(0, focus.at + FOCUS_MS - Date.now())
		);
		return () => clearTimeout(fade);
	}, [focus, focused]);
	// Selecting, the agents picked that are still there.
	const selection = picked
		? unpickDeleted(picked, new Set(), (id) => view.tables.agent.has(id))
		: null;
	const unpaired =
		status.state !== "loading" &&
		(view === whole ? devices : deviceReach(whole, now)).length === 0;

	// Opened for a prompt, the agent's screen waits at its card: the one
	// given, as an action's, or else the one its agent waits on.
	const open = (agent: Agent, attention?: AttentionId) =>
		navigation.navigate("Agent", {
			agent: agent.id,
			attention:
				attention ??
				(agent.activity.state === "needs_input" ? agent.activity.attention : undefined),
		});

	const openMessage = useCallback(
		({ agent, item, position }: MessagePlace) =>
			navigation.navigate("Agent", { agent, message: { item, position } }),
		[navigation]
	);

	const change = (steps: readonly InboxStep[]) => void changeInbox(notices, steps);

	const actionsOf = (agent: Agent): SwipeAction[] => {
		const menu = swipeMenu(view, agent, now);
		if (!menu) return [];
		const actions: SwipeAction[] = [];
		if (menu.dismiss) {
			const { steps } = menu.dismiss;
			actions.push({
				label: t("Dismiss"),
				tone: "secondary",
				onPress: () => change(steps),
			});
		}
		if (menu.wake) {
			const wake = menu.wake;
			actions.push({
				label: t("Wake"),
				tone: "secondary",
				onPress: () => change(wake.steps),
			});
		} else if (menu.snooze) {
			const ids = menu.snooze;
			actions.push({
				label: t("Snooze"),
				tone: "secondary",
				onPress: () => pickSnooze(notices, ids, menu.untilLimit),
			});
		}
		if (menu.settle) {
			const settle = menu.settle;
			actions.push({
				label: settle.label,
				tone: "primary",
				onPress: () => change(settle.steps),
			});
		}
		return actions;
	};

	const placeOf = (agent: Agent) => {
		const workspace = view.tables.workspace.get(agent.workspace);
		return workspace ? deviceName(view, workspace.device) : t("Unknown device");
	};
	// The Mac tag on a row, while several Macs show together.
	const tagFor = (agent: Agent) => tagOf(whole, macs.places, macs.mode, agent);

	const renderItem = ({ item }: { item: InboxItem }) => {
		switch (item.kind) {
			case "admission":
				return <AdmissionCard admission={item.admission} view={view} />;
			case "gate":
				return (
					<RunGateCard
						gate={item.gate}
						view={view}
						now={now}
						marked={isFocused(focus, item.gate.id)}
					/>
				);
			case "review":
				return <RunReviewCard review={item.review} view={view} now={now} />;
			case "needs":
				return (
					<NeedsYou
						items={item.items}
						later={item.later}
						placeOf={placeOf}
						tagOf={tagFor}
						onOpen={open}
						onDismiss={(agent, through) => {
							const step = dismissStep(view, agent, through);
							return step && (() => change([step]));
						}}
						now={now}
					/>
				);
			case "dismissed":
				return (
					<Pressable
						accessibilityRole="button"
						accessibilityState={{ expanded: item.open }}
						onPress={() => setShown((set) => toggle(set, DISMISSED))}
						hitSlop={slop(LINE)}
						style={styles.more}
					>
						<Chevron dir={item.open ? "down" : "right"} size={12} />
						<Text style={styles.moreLabel}>{dismissedRunsText(item.count)}</Text>
					</Pressable>
				);
			case "skills":
				return (
					<SkillChanges
						view={view}
						proposals={item.proposals}
						onOpen={(proposal) => navigation.navigate("SkillProposal", { proposal })}
					/>
				);
			case "filter":
				return <SearchField value={query} onChange={setQuery} />;
			case "empty":
				return <Text style={styles.note}>{t("No agents match")}</Text>;
			case "hidden":
				return (
					<Pressable
						accessibilityRole="button"
						onPress={() => openHiddenProjects(services, item.projects)}
						hitSlop={slop(LINE)}
						style={styles.more}
					>
						<Chevron dir="right" size={12} />
						<Text style={styles.moreLabel}>{t("Hidden projects")}</Text>
						<Text style={styles.groupCount}>{formatNumber(item.projects.length)}</Text>
					</Pressable>
				);
			case "others":
				return (
					<Pressable
						accessibilityRole="button"
						accessibilityState={{ expanded: item.open }}
						onPress={() => setShown((set) => toggle(set, OTHER_PLACES))}
						hitSlop={slop(LINE)}
						style={styles.more}
					>
						<Chevron dir={item.open ? "down" : "right"} size={12} />
						<Text style={styles.moreLabel}>{t("Other places")}</Text>
						<Text style={styles.groupCount}>
							{item.working > 0
								? t("{{count}} active", { count: item.working })
								: formatNumber(item.count)}
						</Text>
					</Pressable>
				);
			case "added": {
				const { project, line } = item;
				return (
					<View style={styles.added}>
						<Text style={styles.addedLine} numberOfLines={1}>
							{line}
						</Text>
						<Button
							small
							label={t("Keep")}
							onPress={() => void setProjectOwn(notices, project, true)}
						/>
						<Button
							small
							label={t("Remove")}
							onPress={() =>
								takeProjectOut(
									services,
									project,
									letsTakeOut(whole, project.id, lets)
								)
							}
						/>
					</View>
				);
			}
			case "group": {
				const { project } = item;
				return (
					<View style={styles.groupLine}>
						<Pressable
							accessibilityRole="button"
							accessibilityState={{ expanded: item.open }}
							accessibilityLabel={
								item.count > 0
									? t("{{name}}, {{count}} agents", {
											name: item.name,
											count: item.count,
										})
									: item.name
							}
							onPress={() => setClosed((set) => toggle(set, item.key.slice(2)))}
							{...newAgentAction(navigation, item.name, project?.id ?? null)}
							hitSlop={slop(GROUP)}
							style={styles.group}
						>
							<Chevron dir={item.open ? "down" : "right"} size={12} />
							<Text style={styles.groupName} numberOfLines={1}>
								{item.name}
							</Text>
							{item.hidden ? (
								<Text style={styles.groupCount}>{t("Hidden")}</Text>
							) : null}
							{item.count > 0 ? (
								<Text style={styles.groupCount}>{formatNumber(item.count)}</Text>
							) : null}
						</Pressable>
						{project ? <NewAgentPlus name={item.name} project={project.id} /> : null}
						{project ? (
							<IconButton
								label={t("More for {{name}}", { name: item.name })}
								onPress={() =>
									openProjectMenu(
										services,
										navigation,
										project,
										item.hidden,
										letsTakeOut(whole, project.id, lets),
										item.other
									)
								}
							>
								<More size={14} />
							</IconButton>
						) : null}
					</View>
				);
			}
			case "notes": {
				const { project } = item;
				return (
					<View style={styles.notes}>
						<Pressable
							accessibilityRole="link"
							accessibilityLabel={
								item.count > 0
									? t("Notes, {{count}} notes", { count: item.count })
									: t("Notes")
							}
							onPress={() => navigation.navigate("Notes", { project })}
							hitSlop={slop(LINE)}
							style={({ pressed }) => [styles.notesOpen, pressed && styles.pressed]}
						>
							<Text style={styles.notesLabel}>{t("Notes")}</Text>
							{item.count > 0 ? (
								<Text style={styles.groupCount}>{formatNumber(item.count)}</Text>
							) : null}
						</Pressable>
						{item.writable ? (
							<IconButton
								label={t("New note")}
								onPress={() =>
									void openNewNote(services, project, (note) =>
										navigation.navigate("Note", { project, note, made: true })
									)
								}
							>
								<Plus size={13} tint={color.mutedForeground} />
							</IconButton>
						) : null}
					</View>
				);
			}
			case "workflows": {
				const { project } = item;
				return (
					<View style={styles.notes}>
						<Pressable
							accessibilityRole="link"
							accessibilityLabel={t("Workflows, {{runs}}", {
								runs: plural(item.count, "run"),
							})}
							onPress={() => navigation.navigate("Workflows", { project })}
							hitSlop={slop(LINE)}
							style={({ pressed }) => [styles.notesOpen, pressed && styles.pressed]}
						>
							<Text style={styles.notesLabel}>{t("Workflows")}</Text>
							{item.status ? <NodeGlyph status={item.status} decorative /> : null}
							<Text style={styles.groupCount}>{formatNumber(item.count)}</Text>
						</Pressable>
					</View>
				);
			}
			case "more":
				return (
					<Pressable
						accessibilityRole="button"
						accessibilityState={{ expanded: item.open }}
						onPress={() => setShown((set) => toggle(set, item.of))}
						hitSlop={slop(LINE)}
						style={[styles.more, item.of !== SETTLED && styles.moreInGroup]}
					>
						<Chevron dir={item.open ? "down" : "right"} size={12} />
						<Text style={styles.moreLabel}>{item.label}</Text>
					</Pressable>
				);
			case "row": {
				const { agent, level } = item.row;
				return (
					<AgentRow
						agent={agent}
						level={level}
						place={placeOf(agent)}
						tag={tagFor(agent)}
						actions={actionsOf(agent)}
						onOpen={open}
						onMore={() => openInboxSheet(services, agent, dialog)}
						picked={selection ? selection.picked.has(agent.id) : null}
						onPick={() => setPicked((state) => state && togglePick(state, agent.id))}
						view={view}
						now={now}
					/>
				);
			}
		}
	};

	const body = unpaired ? (
		<FirstRun
			onScan={() => navigation.navigate("Scan")}
			onByHand={() => navigation.navigate("Settings", { byHand: true })}
		/>
	) : (
		<FlatList
			ref={list}
			data={items}
			keyExtractor={(item) => item.key}
			onScrollToIndexFailed={({ index, averageItemLength }) =>
				list.current?.scrollToOffset({ offset: index * averageItemLength, animated: true })
			}
			renderItem={renderItem}
			CellRendererComponent={Cell}
			contentContainerStyle={styles.content}
			keyboardShouldPersistTaps="handled"
			refreshControl={refreshControl}
			ListHeaderComponent={
				<>
					<MacSwitch view={whole} macs={macs} />
					<CountingQuestion />
				</>
			}
			// Picking agents, a tap on a message would leave the list.
			ListFooterComponent={
				picked === null ? (
					<Conversations query={query} view={view} now={now} onOpen={openMessage} />
				) : undefined
			}
			ListEmptyComponent={
				<Text style={styles.note}>
					{status.state === "loading"
						? t("Loading")
						: tc("No agents yet. Start one on the Mac, and it shows here.")}
				</Text>
			}
		/>
	);
	const framed = (
		<FieldInSight list={list} style={styles.list}>
			{body}
		</FieldInSight>
	);
	// The dispatcher's bar keeps the home indicator clear when it's there.
	const bottom = (devices.length === 0 ? insets.bottom : 0) + 12;
	const bar = selection ? (
		<SelectionBar
			bottom={bottom}
			count={selection.picked.size}
			onActions={() => openSelectionSheet(services, [...selection.picked])}
			onDone={() => setPicked(null)}
		/>
	) : null;
	const notice = <NoticeBar bottom={bottom + (bar ? BAR + 8 : 0)} notices={notices} />;

	// The dispatcher's bar sits under the list once there's a device. Its
	// safe area pad hides behind the keyboard, so the box sits on top of it.
	return (
		<KeyboardAvoidingView
			style={styles.screen}
			// Padding on Android too: it draws edge to edge, so the keyboard no longer shrinks the window.
			behavior="padding"
			keyboardVerticalOffset={-insets.bottom}
		>
			<Header
				title={t("Agents")}
				right={
					<>
						{devices.length > 0 ? (
							<UsageButton onPress={() => navigation.navigate("Usage")} />
						) : null}
						{devices.length > 0 ? (
							<Pressable
								accessibilityRole="button"
								accessibilityLabel={t("Devices: {{summary}}", {
									summary: reachSummary(devices),
								})}
								hitSlop={{ top: 6, bottom: 6 }}
								onPress={() => navigation.navigate("Devices")}
								style={({ pressed }) => [styles.devices, pressed && styles.pressed]}
							>
								<View style={styles.dots}>
									{devices.slice(0, HEADER_DOTS).map((device) => (
										<ConnectionDot
											key={device.id}
											look={device.look}
											size={7}
											surface={color.secondary}
											decorative
										/>
									))}
								</View>
								{/* The dots say how many until there are too many to show. */}
								{devices.length > HEADER_DOTS ? (
									<Text style={styles.devicesLabel}>
										{formatNumber(devices.length)}
									</Text>
								) : null}
							</Pressable>
						) : null}
						{devices.length > 0 ? (
							<IconButton
								label={t("More")}
								onPress={() =>
									choose(t("More"), [
										{
											label: t("New agent"),
											pick: () => navigation.navigate("NewAgent"),
										},
										{
											label: pullsEntryTitle(whole, Date.now()),
											pick: () => navigation.navigate("Pulls"),
										},
										{
											label: t("Scheduled tasks"),
											pick: () => navigation.navigate("Tasks"),
										},
										{
											label: t("Select"),
											pick: () =>
												setPicked({ picked: new Set(), anchor: null }),
										},
									])
								}
							>
								<More />
							</IconButton>
						) : null}
						<IconButton
							label={t("Settings")}
							onPress={() => navigation.navigate("Settings")}
						>
							<Gear />
						</IconButton>
					</>
				}
			/>
			<ConnectionBanner />
			<UpdateBanners />
			{status.state === "failed" ? <Text style={styles.note}>{status.message}</Text> : null}
			{devices.length === 0 ? (
				<>
					{framed}
					{bar}
					{notice}
				</>
			) : (
				<Dispatcher onOpenAgent={(agent) => navigation.navigate("Agent", { agent })}>
					{framed}
					{bar}
					{notice}
				</Dispatcher>
			)}
			<RenameDialog dialog={dialog} />
			<CustomSnoozeHost
				onEditOptions={() => navigation.navigate("SettingsPage", { page: "agent-list" })}
			/>
		</KeyboardAvoidingView>
	);
};

/**
 * The search at the top of the list. It holds what you type itself and
 * hands it on as a transition, so the keyboard never waits for a long list
 * to narrow.
 */
const SearchField = ({ value, onChange }: { value: string; onChange: (text: string) => void }) => {
	const { t } = useI18n();
	const [text, setText] = useState(value);
	const change = (next: string) => {
		setText(next);
		startTransition(() => onChange(next));
	};
	return (
		<View style={styles.filter}>
			<Search size={14} />
			<TextInput
				value={text}
				onChangeText={change}
				placeholder={t("Search agents and conversations")}
				placeholderTextColor={color.subtleForeground}
				accessibilityLabel={t("Search agents and conversations")}
				maxLength={MAX_FIND_QUERY}
				clearButtonMode="while-editing"
				autoCapitalize="none"
				autoCorrect={false}
				spellCheck={false}
				returnKeyType="search"
				style={styles.filterInput}
			/>
			{/* iOS draws its own clear button (clearButtonMode); Android has none. */}
			{!platform.fieldsClear && text.length > 0 ? (
				<Pressable
					onPress={() => change("")}
					accessibilityRole="button"
					accessibilityLabel={t("Clear")}
					hitSlop={8}
					style={styles.filterClear}
				>
					<Close size={14} tint={color.mutedForeground} />
				</Pressable>
			) : null}
		</View>
	);
};

// Compact heights, as the desktop sidebar's. Headers and links shorter than a
// finger reach TOUCH through hitSlop.
const GROUP = 30;
const LINE = 36;
const slop = (height: number) => {
	const extra = Math.max(0, (TOUCH - height) / 2);
	return { top: extra, bottom: extra };
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	list: { flex: 1 },
	content: { paddingHorizontal: 10, paddingTop: 12, paddingBottom: 96, gap: 0 },
	pressed: { backgroundColor: color.accent },
	devices: {
		height: 32,
		flexDirection: "row",
		alignItems: "center",
		gap: 7,
		paddingHorizontal: 10,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.secondary,
	},
	dots: { flexDirection: "row", alignItems: "center", gap: 3 },
	devicesLabel: { color: color.secondaryForeground, fontSize: size.meta, fontWeight: "500" },
	// The project's ⋯ keeps its 44 pt width and overhangs the shorter line.
	groupLine: { height: GROUP, flexDirection: "row", alignItems: "center" },
	group: {
		flex: 1,
		minHeight: GROUP,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 8,
	},
	filter: {
		height: 36,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		marginBottom: 6,
		paddingHorizontal: 10,
		borderRadius: radius.md,
		backgroundColor: color.secondary,
	},
	filterInput: { flex: 1, minWidth: 0, color: color.foreground, fontSize: size.body, padding: 0 },
	filterClear: { padding: 2 },
	groupName: { flex: 1, color: color.mutedForeground, fontSize: size.meta, fontWeight: "600" },
	groupCount: { color: color.mutedForeground, fontSize: size.meta, fontWeight: "500" },
	more: {
		minHeight: LINE,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 8,
	},
	moreInGroup: { paddingLeft: 30 },
	added: {
		minHeight: LINE,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingLeft: 30,
		paddingRight: 8,
	},
	addedLine: { flex: 1, color: color.mutedForeground, fontSize: size.meta },
	// The New note button keeps its 44 pt width and overhangs the shorter line.
	notes: { height: LINE, flexDirection: "row", alignItems: "center" },
	notesOpen: {
		flex: 1,
		minHeight: LINE,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingLeft: 30,
		paddingRight: 8,
		borderRadius: radius.sm,
	},
	notesLabel: { flex: 1, color: color.secondaryForeground, fontSize: 12.5 },
	moreLabel: { color: color.mutedForeground, fontSize: 12.5 },
	note: { color: color.mutedForeground, fontSize: size.small, padding: 16 },
});
