// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The first screen, laid out as the desktop's projects view: the cards
// devices raised about programs asking to get in, which you answer on the
// Mac, and the runs that wait for your review on GitHub, which a push
// about one scrolls to, then a box of the agents waiting on you with
// their answers, then
// the skill changes waiting for you, then the search, then the pinned
// ones, then one group per project, then the hidden projects and the Working, snoozed and settled shelves.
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

import { t, useI18n, formatNumber } from "@maxhq/shared/i18n";

import { startTransition, useCallback, useEffect, useRef, useState } from "react";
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

import type {
	Admission,
	Agent,
	AttentionId,
	NodeStatus,
	Project,
	RunGate,
	RunReview,
	ProjectId,
	SkillProposal,
} from "@maxhq/shared/bindings";
import { MAX_FIND_QUERY } from "@maxhq/shared/find/search";
import { useNow } from "@maxhq/shared/lib/clock";
import { searchWords } from "@maxhq/shared/lib/words";
import { skillProposals } from "@maxhq/shared/skills/library";
import { agentLook } from "@maxhq/shared/status/activity";
import { formatAgoShort, formatClock, plural } from "@maxhq/shared/status/format";
import { deviceReach } from "@maxhq/shared/status/reach";
import {
	changeInbox,
	dismissFailures,
	dismissKept,
	type InboxNotices,
	undoNotice,
	watchAutoSettles,
} from "@maxhq/shared/ui/inbox-notice";
import { openAdmissions } from "@maxhq/shared/ui/admission";
import { openRunReviews } from "@maxhq/shared/run-gates/answer";
import { openRunGates } from "@maxhq/shared/run-gates/gates";
import { toDoText, waitsOnAction } from "@maxhq/shared/actions/actions";
import { toDoOf } from "@maxhq/shared/view/badge";
import type { MessagePlace } from "@maxhq/shared/palette/entries";
import type { KeptWorktree } from "@maxhq/shared/ui/delete-agents";
import { type Picked, togglePick, unpickDeleted } from "@maxhq/shared/ui/selection";
import type { InboxStep } from "@maxhq/shared/view/inbox-actions";
import { inboxList, type InboxRow, swipeMenu } from "@maxhq/shared/view/inbox-list";
import { notesEntry, remoteNotesReach } from "@maxhq/shared/view/notes";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName, type NeedsYouItem } from "@maxhq/shared/view/select";
import { chipOf, projectRuns } from "@maxhq/shared/workflow/select";

import type { ScreenProps } from "../../navigation";
import { platform } from "../../platform";
import { useBackPress } from "../../platform/back";
import { useServices, useView } from "../../services";
import { color, font, radius, size, tint, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { choose } from "../../ui/choose";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { copyText } from "../../ui/copy";
import { ActivityDot, ConnectionDot } from "../../ui/Dot";
import { Header, IconButton } from "../../ui/Header";
import { CircleCheck, ClipboardCheck, Copy, FolderGit2 } from "../../ui/glyphs";
import { Chevron, Close, Gear, More, Plus, Search } from "../../ui/Icon";
import { Pill } from "../../ui/Pill";
import { usePullToRefresh } from "../../ui/Refresh";
import { type SwipeAction, SwipeRow } from "../../ui/SwipeRow";
import { ActionEventCard } from "../attention/ActionCard";
import { AdmissionCard } from "../attention/AdmissionCard";
import { FOCUS_MS, focusIndex, gateFocus, gateKey, isFocused } from "../attention/run-gate-focus";
import { RunGateCard } from "../attention/RunGateCard";
import { RunReviewCard } from "../attention/RunReviewCard";
import { AttentionCard } from "../attention/AttentionCard";
import { promptOfEvent } from "../attention/prompt";
import { usePromptTones } from "../attention/prompt-prefs";
import { chipLook } from "../agent/limits";
import { createRenameDialog } from "../agent/more";
import { tagOf } from "../macs/macs";
import { MacSwitch } from "../macs/MacSwitch";
import { MacTag } from "../macs/MacTag";
import { useMacs, useMacView } from "../macs/useMacs";
import { RenameDialog } from "../agent/RenameDialog";
import { renamesOf } from "../agent/renames";
import { reachSummary } from "../devices/summary";
import { Dispatcher } from "../dispatcher/Dispatcher";
import { NewAgentPlus, newAgentAction } from "../new-agent/NewAgentPlus";
import { openNewNote } from "../notes/NotesScreen";
import { pullsEntryTitle } from "../pulls/pulls";
import { SkillChanges } from "../skills/SkillChanges";
import { NodeGlyph } from "../workflow/NodeGlyph";
import { RowRunChip, useOpenRun } from "../workflow/RunChips";
import { workflowsEntry } from "../workflow/runs";
import { UpdateBanners } from "../updates/UpdateBanners";
import { UsageButton } from "../usage/UsageButton";
import { Conversations } from "./Conversations";
import { CustomSnoozeHost } from "./CustomSnooze";
import { FirstRun } from "./FirstRun";
import { openInboxSheet, openSelectionSheet } from "./InboxSheet";
import { noticesOf, useNotices } from "./notices";
import { useInboxPrefs } from "./prefs";
import { openHiddenProjects, openProjectMenu } from "./ProjectMenu";
import { loudRow, phoneRowMeta, rowStatus, rowSubtitle, spokenRowActions } from "./rows";
import { pickSnooze } from "./SnoozeSheet";
import { tc } from "../macs/wording";

/** One entry of the list, top to bottom. */
type Item =
	| { readonly kind: "admission"; readonly key: string; readonly admission: Admission }
	| { readonly kind: "gate"; readonly key: string; readonly gate: RunGate }
	| { readonly kind: "review"; readonly key: string; readonly review: RunReview }
	| {
			readonly kind: "needs";
			readonly key: string;
			readonly items: readonly NeedsYouItem[];
			/** The actions you put off with Later, folded under one line. */
			readonly later: readonly NeedsYouItem[];
	  }
	| {
			readonly kind: "skills";
			readonly key: string;
			readonly proposals: readonly SkillProposal[];
	  }
	| { readonly kind: "filter"; readonly key: string }
	| {
			readonly kind: "group";
			readonly key: string;
			readonly name: string;
			readonly count: number;
			readonly open: boolean;
			/** The group's project, for its menu; null for a shelf or a group with none. */
			readonly project: Project | null;
			/** Whether you hid the project, which shows while an agent calls it back. */
			readonly hidden: boolean;
	  }
	| { readonly kind: "row"; readonly key: string; readonly row: InboxRow }
	| {
			readonly kind: "notes";
			readonly key: string;
			readonly project: ProjectId;
			/** How many live notes it has. */
			readonly count: number;
			/** Whether a new note can be made. */
			readonly writable: boolean;
	  }
	| {
			readonly kind: "workflows";
			readonly key: string;
			readonly project: ProjectId;
			/** How many runs it has. */
			readonly count: number;
			/** Its liveliest run's state, or null once that's done. */
			readonly status: NodeStatus | null;
	  }
	| {
			readonly kind: "more";
			readonly key: string;
			/** The group it opens, or "settled". */
			readonly of: string;
			readonly label: string;
			readonly open: boolean;
	  }
	| { readonly kind: "hidden"; readonly key: string; readonly projects: readonly Project[] }
	| { readonly kind: "empty"; readonly key: string };

const SETTLED = "settled";
// How many device dots the header's button shows before it lets the count speak.
const HEADER_DOTS = 6;

/**
 * The list's entries: the groups you closed show only their heading,
 * unless the filter has words, which opens them all.
 */
const itemsOf = (
	view: ViewState,
	now: number,
	closed: ReadonlySet<string>,
	shown: ReadonlySet<string>,
	options: { readonly workingShelf: boolean; readonly words: readonly string[] }
): Item[] => {
	const list = inboxList(view, now, options);
	const filtering = options.words.length > 0;
	const items: Item[] = [];
	for (const admission of openAdmissions(view)) {
		items.push({ kind: "admission", key: `a:${admission.id}`, admission });
	}
	for (const gate of openRunGates(view)) {
		items.push({ kind: "gate", key: gateKey(gate.id), gate });
	}
	for (const review of openRunReviews(view)) {
		items.push({ kind: "review", key: `review:${review.id}`, review });
	}
	if (list.waiting.length + list.later.length > 0)
		items.push({ kind: "needs", key: "needs", items: list.waiting, later: list.later });
	const proposals = skillProposals(view);
	if (proposals.length > 0) items.push({ kind: "skills", key: "skills", proposals });
	if (filtering || view.tables.agent.size > 0) items.push({ kind: "filter", key: "filter" });
	const before = items.length;
	const group = (
		key: string,
		name: string,
		rows: readonly InboxRow[],
		older: readonly InboxRow[],
		project: ProjectId | null = null,
		hidden = false
	) => {
		const notes = project ? notesEntry(view, project, remoteNotesReach(view, project)) : null;
		const runs = project ? projectRuns(view, project) : [];
		if (rows.length + older.length === 0 && !notes && runs.length === 0) return;
		const open = filtering || !closed.has(key);
		items.push({
			kind: "group",
			key: `g:${key}`,
			name,
			count: rows.length + older.length,
			open,
			project: project ? (view.tables.project.get(project) ?? null) : null,
			hidden,
		});
		if (!open) return;
		if (project && notes) items.push({ kind: "notes", key: `n:${key}`, project, ...notes });
		if (project && runs.length > 0) {
			items.push({ kind: "workflows", key: `w:${key}`, project, ...workflowsEntry(runs) });
		}
		for (const row of rows) items.push({ kind: "row", key: row.agent.id, row });
		if (older.length > 0) {
			const more = shown.has(key);
			items.push({
				kind: "more",
				key: `o:${key}`,
				of: key,
				label: more ? t("Hide older") : t("{{count}} older", { count: older.length }),
				open: more,
			});
			if (more) for (const row of older) items.push({ kind: "row", key: row.agent.id, row });
		}
	};
	group("pinned", t("Pinned"), list.pinned, []);
	for (const g of list.groups) group(g.key, g.name, g.rows, g.older, g.project, g.hidden);
	if (list.hidden.length > 0) {
		items.push({ kind: "hidden", key: "hidden", projects: list.hidden });
	}
	group("working", t("Working"), list.working, []);
	group(
		"snoozed",
		t("Snoozed"),
		list.snoozed.map((agent) => ({ agent, level: 0 })),
		[]
	);
	if (list.settled.length > 0) {
		const more = shown.has(SETTLED);
		items.push({
			kind: "more",
			key: "settled",
			of: SETTLED,
			label: t("{{count}} settled", { count: list.settled.length }),
			open: more,
		});
		if (more) {
			for (const agent of list.settled) {
				items.push({ kind: "row", key: agent.id, row: { agent, level: 0 } });
			}
		}
	}
	if (filtering && items.length === before) items.push({ kind: "empty", key: "empty" });
	return items;
};

const toggle = (set: ReadonlySet<string>, key: string): Set<string> => {
	const next = new Set(set);
	if (!next.delete(key)) next.add(key);
	return next;
};

export const InboxScreen = ({ navigation }: ScreenProps<"Inbox">) => {
	const { t } = useI18n();

	const services = useServices();
	const whole = useView((s) => s.view);
	// Showing one Mac at a time, the list holds only that Mac's.
	const macs = useMacs();
	const view = useMacView(whole, macs);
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

	const devices = deviceReach(view, now);
	const items = itemsOf(view, now, closed, shown, { workingShelf, words: searchWords(query) });
	const list = useRef<FlatList<Item>>(null);
	const focus = useStore(gateFocus, (state) => state.focus);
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

	const renderItem = ({ item }: { item: Item }) => {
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
						now={now}
					/>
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
									openProjectMenu(services, navigation, project, item.hidden)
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
			contentContainerStyle={styles.content}
			keyboardShouldPersistTaps="handled"
			refreshControl={refreshControl}
			ListHeaderComponent={<MacSwitch view={whole} macs={macs} />}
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
								<Text style={styles.devicesLabel}>
									{t("{{count}} devices", { count: devices.length })}
								</Text>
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
					{body}
					{bar}
					{notice}
				</>
			) : (
				<Dispatcher onOpenAgent={(agent) => navigation.navigate("Agent", { agent })}>
					{body}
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
 * The green box of agents waiting on you, each with its prompt when the
 * view has it: the questions first, then each action an agent asked you to
 * do, and last a Later line that opens the actions you put off.
 */
const NeedsYou = ({
	items,
	later,
	placeOf,
	tagOf,
	onOpen,
	now,
}: {
	items: readonly NeedsYouItem[];
	later: readonly NeedsYouItem[];
	placeOf: (agent: Agent) => string;
	tagOf: (agent: Agent) => string | null;
	onOpen: (agent: Agent, attention?: AttentionId) => void;
	now: number;
}) => {
	const { t } = useI18n();
	const [laterOpen, setLaterOpen] = useState(false);
	const tones = usePromptTones();
	// Each action counts, as each gets its own card.
	const count = items.reduce((sum, item) => sum + Math.max(1, item.actions.length), 0);
	return (
		<View style={styles.needs} accessibilityLabel={t("Needs you")}>
			<View style={styles.needsHead}>
				<Text accessibilityRole="header" style={styles.needsTitle}>
					{t("Needs you")}
				</Text>
				{count > 0 ? (
					<View style={styles.needsCount}>
						<Text style={styles.needsCountText}>{formatNumber(count)}</Text>
					</View>
				) : null}
			</View>
			{items.map(({ agent, attention, kind, actions }) => {
				const tag = tagOf(agent);
				if (kind === "action") {
					return actions.map((event) => (
						<ActionEventCard
							key={event.id}
							event={event}
							agent={agent.id}
							vendor={agent.vendor}
							title={agent.title}
							tag={tag ? <MacTag name={tag} /> : undefined}
							onOpen={() => onOpen(agent, event.id)}
						/>
					));
				}
				return attention ? (
					<AttentionCard
						key={agent.id}
						prompt={promptOfEvent(attention)}
						vendor={agent.vendor}
						title={agent.title}
						place={placeOf(agent)}
						tag={tag ? <MacTag name={tag} /> : undefined}
						onOpen={() => onOpen(agent)}
					/>
				) : (
					<Pressable
						key={agent.id}
						accessibilityRole="link"
						onPress={() => onOpen(agent)}
						style={({ pressed }) => [styles.ask, pressed && styles.pressed]}
					>
						<ActivityDot
							look="needs_input"
							surface={tint(color.ready, 0.07)}
							decorative
						/>
						<View style={styles.text}>
							<Text style={styles.title} numberOfLines={1}>
								{agent.title}
							</Text>
							<Text style={styles.askSub} numberOfLines={1}>
								{t("Waiting on you, on {{device}}", { device: placeOf(agent) })}
							</Text>
						</View>
						{tag ? <MacTag name={tag} /> : null}
						<Text style={styles.meta}>
							{formatAgoShort(agent.last_activity_at, now)}
						</Text>
					</Pressable>
				);
			})}
			{later.length > 0 ? (
				<Pressable
					accessibilityRole="button"
					accessibilityState={{ expanded: laterOpen }}
					onPress={() => setLaterOpen((open) => !open)}
					style={({ pressed }) => [styles.laterLine, pressed && styles.pressed]}
				>
					<Chevron dir={laterOpen ? "down" : "right"} size={11} />
					<Text style={styles.laterLabel}>{t("Later")}</Text>
					<Text style={styles.groupCount}>
						{formatNumber(later.reduce((sum, item) => sum + item.actions.length, 0))}
					</Text>
				</Pressable>
			) : null}
			{laterOpen
				? later.flatMap(({ agent, actions }) =>
						actions.map((event) => (
							<Pressable
								key={event.id}
								accessibilityRole="link"
								onPress={() => onOpen(agent, event.id)}
								style={({ pressed }) => [styles.ask, pressed && styles.pressed]}
							>
								<ClipboardCheck
									size={14}
									color={tones.action.accent}
									strokeWidth={2}
								/>
								<View style={styles.text}>
									<Text style={styles.title} numberOfLines={1}>
										{event.summary}
									</Text>
									<Text style={styles.laterSub} numberOfLines={1}>
										{agent.title}
									</Text>
								</View>
								{event.action?.clock.later_until != null ? (
									<Text style={styles.meta}>
										{t("Until {{time}}", {
											time: formatClock(event.action.clock.later_until),
										})}
									</Text>
								) : null}
							</Pressable>
						))
					)
				: null}
		</View>
	);
};

const AgentRow = ({
	agent,
	level,
	place,
	tag,
	actions,
	onOpen,
	onMore,
	picked,
	onPick,
	view,
	now,
}: {
	agent: Agent;
	level: number;
	place: string;
	/** The short name of the agent's Mac, while several Macs show together. */
	tag: string | null;
	actions: readonly SwipeAction[];
	onOpen: (agent: Agent) => void;
	onMore: () => void;
	/** Whether the row is picked while selecting, or null when not selecting. */
	picked: boolean | null;
	onPick: () => void;
	view: ViewState;
	now: number;
}) => {
	const { t } = useI18n();

	const look = agentLook(agent, now);
	const meta = phoneRowMeta(view, agent, now);
	// The actions it asked of you that you haven't put off, as the desktop's
	// To do chip counts them, beside its spinner while it works on.
	const toDo = toDoOf(view, agent, now).length;
	const onAction = waitsOnAction(view, agent);
	const tones = usePromptTones();
	// A lead's latest run, as a chip that opens it, unless selecting.
	const chip = picked === null ? chipOf(view, agent.id) : null;
	// What the agent uses, past 1 GB, while memory grows, or while it's busy.
	const usage = chipLook(agent.usage);
	const openRun = useOpenRun();
	const content = (
		<View style={[styles.row, { paddingLeft: 10 + level * 16 }]}>
			{picked === null ? null : picked ? (
				<CircleCheck size={18} strokeWidth={1.9} color={color.primary} />
			) : (
				<View style={styles.ring} />
			)}
			<ActivityDot look={look} />
			<View style={styles.text}>
				<Text style={[styles.title, !loudRow(look) && styles.quiet]} numberOfLines={1}>
					{agent.title}
				</Text>
				<Text style={styles.sub} numberOfLines={1}>
					{rowSubtitle(agent.vendor, place, look, rowStatus(agent, now))}
				</Text>
			</View>
			{tag ? <MacTag name={tag} /> : null}
			{chip ? <RowRunChip chip={chip} /> : null}
			{usage ? <Pill label={usage.text} tone={usage.hot ? "warn" : "plain"} /> : null}
			{toDo > 0 ? <Pill label={toDoText(toDo)} accent={tones.action} /> : null}
			{meta.kind === "input" && !onAction ? (
				<Pill label={t("Input")} accent={tones.question} />
			) : meta.kind === "input" ? null : (
				<Text
					style={[
						styles.meta,
						meta.kind === "asleep" && styles.asleep,
						meta.kind === "update" && styles.update,
					]}
				>
					{meta.text}
				</Text>
			)}
		</View>
	);
	// Selecting, a tap picks the row and a swipe does nothing.
	if (picked !== null) {
		return (
			<Pressable
				accessibilityRole="checkbox"
				accessibilityState={{ checked: picked }}
				accessibilityLabel={agent.title}
				onPress={onPick}
				style={({ pressed }) => [styles.pick, pressed && styles.pressed]}
			>
				{content}
			</Pressable>
		);
	}
	return (
		<SwipeRow
			actions={actions}
			spoken={spokenRowActions(chip, openRun)}
			onPress={() => onOpen(agent)}
			onLongPress={onMore}
			label={usage ? `${agent.title}, ${usage.spoken}` : agent.title}
		>
			{content}
		</SwipeRow>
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

/** While selecting: how many agents are picked, their Actions, and Done. */
const SelectionBar = ({
	bottom,
	count,
	onActions,
	onDone,
}: {
	bottom: number;
	count: number;
	onActions: () => void;
	onDone: () => void;
}) => {
	const { t } = useI18n();
	return (
		<View style={[styles.notice, styles.notices, styles.bar, { bottom }]}>
			<Text style={styles.noticeText} accessibilityLiveRegion="polite">
				{t("{{countText}} agents selected", { count, countText: formatNumber(count) })}
			</Text>
			<Button
				label={t("Actions")}
				tone="primary"
				small
				disabled={count === 0}
				onPress={onActions}
			/>
			<Pressable accessibilityRole="button" onPress={onDone} style={styles.undo}>
				<Text style={styles.undoLabel}>{t("Done")}</Text>
			</Pressable>
		</View>
	);
};

/** The worktrees that stayed when you deleted their agents: why, and each one's folder to copy. */
const KeptCard = ({
	kept,
	onDismiss,
}: {
	kept: readonly KeptWorktree[];
	onDismiss: () => void;
}) => {
	const { t } = useI18n();
	return (
		<View style={[styles.notice, styles.kept]} accessibilityLiveRegion="polite">
			<View style={styles.keptMark}>
				<FolderGit2 size={15} strokeWidth={2} color={color.mutedForeground} />
			</View>
			<View style={styles.keptList}>
				{kept.map(({ text, path }) => (
					<View key={path} style={styles.keptOne}>
						<View style={styles.keptWords}>
							<Text style={styles.keptText}>{text}</Text>
							<Text selectable style={styles.keptPath}>
								{path}
							</Text>
						</View>
						<IconButton label={t("Copy path")} onPress={() => copyText(path)}>
							<Copy size={15} strokeWidth={2} color={color.secondaryForeground} />
						</IconButton>
					</View>
				))}
			</View>
			<IconButton label={t("Dismiss")} onPress={onDismiss}>
				<Close size={14} tint={color.mutedForeground} />
			</IconButton>
		</View>
	);
};

/** The worktrees that stayed, over the last change with its Undo, or what went wrong. */
const NoticeBar = ({ bottom, notices }: { bottom: number; notices: InboxNotices }) => {
	const { t } = useI18n();

	const notice = useNotices((s) => s.notice);
	const failures = useNotices((s) => s.failures);
	const kept = useNotices((s) => s.kept);
	if (kept.length + failures.length === 0 && !notice) return null;
	return (
		<View pointerEvents="box-none" style={[styles.notices, { bottom }]}>
			{kept.length > 0 ? (
				<KeptCard kept={kept} onDismiss={() => dismissKept(notices)} />
			) : null}
			{failures.length > 0 ? (
				<Pressable
					accessibilityRole="alert"
					onPress={() => dismissFailures(notices)}
					style={styles.notice}
				>
					<Text style={styles.failed}>{failures.join(" ")}</Text>
				</Pressable>
			) : notice ? (
				<View style={styles.notice} accessibilityLiveRegion="polite">
					<Text style={styles.noticeText}>{notice.text}</Text>
					<Pressable
						accessibilityRole="button"
						onPress={() => undoNotice(notices)}
						style={styles.undo}
					>
						<Text style={styles.undoLabel}>{t("Undo")}</Text>
					</Pressable>
				</View>
			) : null}
		</View>
	);
};

// Compact heights, as the desktop sidebar's. A row stays the full width, so
// it is easy to hit; shorter headers and links reach TOUCH through hitSlop.
const ROW = 40;
const GROUP = 30;
const LINE = 36;
// The selection bar's height, which the notice sits above.
const BAR = 48;
const slop = (height: number) => {
	const extra = Math.max(0, (TOUCH - height) / 2);
	return { top: extra, bottom: extra };
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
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
	needs: {
		marginBottom: 8,
		padding: 6,
		gap: 4,
		borderRadius: 10,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: tint(color.ready, 0.22),
		backgroundColor: tint(color.ready, 0.07),
	},
	needsHead: {
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 6,
		paddingVertical: 3,
	},
	needsTitle: { color: color.readyText, fontSize: size.meta, fontWeight: "600" },
	needsCount: {
		minWidth: 16,
		height: 16,
		paddingHorizontal: 4,
		borderRadius: 8,
		backgroundColor: tint(color.ready, 0.18),
		alignItems: "center",
		justifyContent: "center",
	},
	needsCountText: { color: color.readyText, fontSize: size.pill, fontWeight: "600" },
	ask: {
		minHeight: ROW,
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingLeft: 10,
		paddingRight: 8,
		borderRadius: radius.sm,
	},
	askSub: { color: color.readyText, fontSize: size.meta },
	laterLine: {
		minHeight: 32,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 8,
		borderRadius: radius.sm,
	},
	laterLabel: { color: color.mutedForeground, fontSize: size.meta, fontWeight: "500" },
	laterSub: { color: color.mutedForeground, fontSize: size.meta },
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
	pick: { borderRadius: radius.sm },
	ring: {
		width: 18,
		height: 18,
		borderRadius: 9,
		borderWidth: 1.5,
		borderColor: color.mutedForeground,
	},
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
	row: { minHeight: ROW, flexDirection: "row", alignItems: "center", gap: 10, paddingRight: 8 },
	text: { flex: 1, minWidth: 0, gap: 1 },
	title: { color: color.foregroundStrong, fontSize: size.body },
	quiet: { color: color.terminal },
	sub: { color: color.mutedForeground, fontSize: size.meta },
	meta: { color: color.mutedForeground, fontSize: size.meta },
	asleep: { color: color.subtleForeground },
	update: { color: color.primary, fontWeight: "600" },
	note: { color: color.mutedForeground, fontSize: size.small, padding: 16 },
	notices: { position: "absolute", left: 12, right: 12, gap: 8 },
	notice: {
		flexDirection: "row",
		alignItems: "center",
		gap: 12,
		paddingLeft: 14,
		paddingRight: 4,
		minHeight: 48,
		borderRadius: radius.md,
		backgroundColor: color.secondary,
		borderColor: color.input,
		borderWidth: StyleSheet.hairlineWidth,
	},
	bar: { minHeight: BAR, gap: 12 },
	// The text starts level with the middle of the buttons beside it.
	kept: { alignItems: "flex-start" },
	keptMark: { height: TOUCH, justifyContent: "center" },
	keptList: { flex: 1, minWidth: 0, paddingBottom: 12 },
	keptOne: { flexDirection: "row", alignItems: "flex-start" },
	keptWords: { flex: 1, minWidth: 0, gap: 3, paddingTop: 13 },
	keptText: { color: color.foreground, fontSize: size.small, lineHeight: 18 },
	keptPath: { color: color.mutedForeground, fontFamily: font.mono, fontSize: size.tiny },
	noticeText: { flex: 1, color: color.foreground, fontSize: size.small, paddingVertical: 10 },
	undo: { minHeight: TOUCH, minWidth: TOUCH, paddingHorizontal: 10, justifyContent: "center" },
	undoLabel: { color: color.primary, fontSize: size.small, fontWeight: "600" },
	failed: { flex: 1, color: color.errorText, fontSize: size.small, paddingVertical: 12 },
});
