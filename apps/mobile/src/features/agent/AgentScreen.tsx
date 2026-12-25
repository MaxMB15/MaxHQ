// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One agent: its feed, newest at the bottom, drawn as the desktop draws it,
// with replies and your messages as Markdown, each tool step as one line
// that opens to show more, and its approvals and questions as cards, then a
// box to send it a message. A finished turn's steps fold as Settings says.
// Opened for a prompt, it scrolls to that prompt's card, or to the end when
// the feed has none, and opened for a message a search found, to that
// message. Looking at a done agent marks it
// seen. Until the devices answer, an agent the view doesn't have yet shows
// Loading. Pulling the feed down tries the devices again and reloads its
// newest page. New output keeps the feed at its end while you read there,
// and a finger on the feed stops that until it comes to rest at the end
// again. Scrolled up, a Latest button over the feed takes it back. Find,
// from the header or More, searches the whole feed and goes to each match,
// and Your prompts, from More, jumps to a prompt you sent. The header's
// second line opens the agent's details. Ports the agent's processes listen
// on stack at the top of the feed, and the ones this phone forwards show as
// chips under the header. Over the composer sit the clone, moved and resume
// banners and the setup command of the agent's worktree, as on the desktop.
// Whatever sits over and under the feed gives way to it, so a prompt always
// shows what its buttons approve, and folds away while the keyboard is up.
// Hidden under other screens for a while, it lets its feed go and loads it
// again, at the end, when it shows.

import { useI18n } from "@maxhq/shared/i18n";

import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	FlatList,
	Keyboard,
	KeyboardAvoidingView,
	Platform,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";

import { isAction } from "@maxhq/shared/actions/actions";
import { canAllow } from "@maxhq/shared/agent-tools/scope";
import { FindProvider } from "@maxhq/shared/agent-view/find-context";
import {
	finishedLead,
	finishedNote,
	finishedTitle,
	subAgentLead,
	useKeepSubAgent,
} from "@maxhq/shared/agent-view/finished";
import { movedTo } from "@maxhq/shared/agent-view/outside";
import type { Agent, AgentId, AttentionId } from "@maxhq/shared/bindings";
import { useShownLately } from "@maxhq/shared/data/shown-lately";
import { useNow } from "@maxhq/shared/lib/clock";
import { agentLook, agentStatusText, isResting } from "@maxhq/shared/status/activity";
import { formatClock } from "@maxhq/shared/status/format";
import { agentKindName } from "@maxhq/shared/status/agent-kind";
import { type FeedRow, feedIndexOf, rowsSince } from "@maxhq/shared/timeline/output";
import { useTimeline } from "@maxhq/shared/timeline/use-timeline";
import { lookAt } from "@maxhq/shared/view/seen";
import { attentionOf, deviceName } from "@maxhq/shared/view/select";

import type { ScreenProps, Screens } from "../../navigation";
import { useAppActive, useServices, useSteadyView, useView } from "../../services";
import { color, size } from "../../theme";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { Header } from "../../ui/Header";
import { notifyError } from "../../ui/notice";
import { usePullToRefresh } from "../../ui/Refresh";
import { ActionEventCard } from "../attention/ActionCard";
import { AttentionCard } from "../attention/AttentionCard";
import { promptWithoutCard } from "../attention/prompt";
import { useBoxSending } from "../composer/open-boxes";
import { useLetsPhone } from "../phone/everything";
import { PullChips } from "../pulls";
import { useLingerMs } from "../settings/linger-pref";
import { Automations } from "../tasks";
import { LeaseChips } from "../test-hosts/LeaseChips";
import { RunChipBar } from "../workflow/RunChips";
import { AgentMore } from "./AgentMore";
import { CloneBanner } from "./CloneBanner";
import { ControlChips } from "./ControlChips";
import { hasComposer } from "./compose";
import { Composer } from "./Composer";
import { ExportBar, useConversationExport } from "./ExportConversation";
import { FeedProvider } from "./feed-context";
import { FindBar, FindButton, useFeedFind } from "./FeedFind";
import type { FoundMessage } from "./find";
import { useFeedFollow } from "./FeedFollow";
import { FinishedAgent } from "./FinishedAgent";
import { useFeedItem, useFoldedFeed } from "./FoldedFeed";
import { PlaceLine, SkillsChip } from "./HeaderLine";
import { Latest } from "./Latest";
import { MakingBanner } from "./MakingBanner";
import { MovedBanner } from "./MovedBanner";
import { Divider } from "./Notices";
import { feedScroll, missingAgent, type OpenedFor, opensAtEnd } from "./opening";
import { OutsideBanner, SessionMoved } from "./OutsideBanner";
import { loadPermissions, permissions } from "./permissions";
import { ForwardChips, PortOffers } from "./PortOffers";
import { PromptsSheet } from "./PromptsSheet";
import { useShownTitle } from "./renames";
import { ResumeBanner } from "./ResumeBanner";
import { useRewindSheet } from "./RewindSheet";
import { RunawayCard } from "./RunawayCard";
import { WorktreeSetup } from "./WorktreeSetup";

type Back = { label: string; onPress: () => void };

export const AgentScreen = ({ navigation, route }: ScreenProps<"Agent">) => {
	const { t } = useI18n();

	const id = route.params.agent;
	// Tokens leave this one as it is, so the header reads them on its own.
	const agent = useSteadyView().tables.agent.get(id);
	const back = { label: t("Back to agents"), onPress: () => navigation.goBack() };
	// A screen under others lets its feed go a while after it was hidden, so
	// screens left on the stack don't each hold a feed in memory, and opens
	// it again when it shows. How long is this phone's Memory setting. It
	// keeps the feed while a message it sent is on its way.
	const focused = useIsFocused();
	const sending = useBoxSending(id);
	const kept = useShownLately(focused || sending, useLingerMs());
	// The prompt or message the feed last went to, so each push or tap moves
	// it once, kept here while the screen lets its feed go.
	const [went, setWent] = useState<OpenedFor>(undefined);

	if (!kept) {
		return (
			<View style={styles.screen}>
				<Header title={agent?.title ?? finishedTitle(id) ?? ""} back={back} />
			</View>
		);
	}
	if (!agent) return <MissingAgent id={id} back={back} />;
	return (
		<AgentBody
			agent={agent}
			attention={route.params.attention}
			message={route.params.message}
			went={went}
			onWent={setWent}
			back={back}
		/>
	);
};

/**
 * An agent the view doesn't have: Loading while the devices may still send
 * it, then gone. A sub-agent gone with its session points to where the
 * session went, and one that finished shows its history.
 */
const MissingAgent = ({ id, back }: { id: AgentId; back: Back }) => {
	const { t } = useI18n();

	const status = useView((s) => s.status);
	const view = useSteadyView();
	const moved = movedTo(view.tables.agent, id);
	const lead = moved ? null : finishedLead(view, id);
	const loading = missingAgent(status, view, useNow(1_000)) === "loading";
	if (lead) return <FinishedAgent id={id} lead={lead} back={back} />;
	return (
		<View style={styles.screen}>
			<Header title="" back={back} />
			<ConnectionBanner />
			{moved ? (
				<View style={styles.gone}>
					<SessionMoved lead={moved} />
				</View>
			) : (
				<Text style={[styles.note, styles.gone]}>
					{loading ? t("Loading") : (finishedNote(view, id) ?? t("This agent is gone."))}
				</Text>
			)}
		</View>
	);
};

/** Whether the keyboard is up, from the moment it starts to show on iOS. */
const useKeyboardShown = (): boolean => {
	const [shown, setShown] = useState(false);
	useEffect(() => {
		const ios = Platform.OS === "ios";
		const show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", () =>
			setShown(true)
		);
		const hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () =>
			setShown(false)
		);
		return () => {
			show.remove();
			hide.remove();
		};
	}, []);
	return shown;
};

/** Marks the agent seen while its screen is in front and the app is open. */
const useLookingAt = (agent: Agent) => {
	const services = useServices();
	const focused = useIsFocused();
	const active = useAppActive();
	const looking = focused && active;
	// Coming back to the agent tries a failed clear again; staying on it doesn't.
	const fresh = useRef(true);
	useEffect(() => {
		if (!looking) {
			fresh.current = true;
			return;
		}
		lookAt(services, agent.id, fresh.current);
		fresh.current = false;
	}, [looking, services, agent]);
};

/**
 * What sits above the feed or between it and the composer. It gives way to
 * the feed, scrolling when it doesn't fit, so a prompt never shows its
 * buttons without what they approve. The keyboard leaves room for neither,
 * so it's `folded` then, kept as it was.
 */
const Strips = ({ folded, children }: { folded: boolean; children: ReactNode }) => (
	<ScrollView
		style={[styles.strips, folded ? styles.folded : null]}
		alwaysBounceVertical={false}
		keyboardShouldPersistTaps="handled"
	>
		{children}
	</ScrollView>
);

const AgentBody = ({
	agent,
	attention,
	message,
	went,
	onWent,
	back,
}: {
	agent: Agent;
	attention?: AttentionId;
	/** A message a search found, to go to and mark. */
	message?: FoundMessage;
	went: OpenedFor;
	onWent: (target: OpenedFor) => void;
	back: Back;
}) => {
	const { t } = useI18n();

	const { source } = useServices();
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	useLookingAt(agent);
	const view = useSteadyView();
	// So the screen can show the history once the sub-agent finishes.
	useKeepSubAgent(agent, subAgentLead(view.tables.agent, agent));
	const timeline = useTimeline(source, agent.id);
	const status = useStore(timeline.store, (s) => s.status);
	const error = useStore(timeline.store, (s) => s.error);
	const hasOlder = useStore(timeline.store, (s) => s.hasOlder);
	const loadingOlder = useStore(timeline.store, (s) => s.loadingOlder);
	const queued = useStore(timeline.store, (s) => s.queued);
	const { rows, folding } = useFoldedFeed(timeline.store, isResting(agent.activity));
	const asking = attentionOf(view, agent);
	const workspace = view.tables.workspace.get(agent.workspace);
	const device = workspace ? deviceName(view, workspace.device) : t("this device");
	const project = workspace?.project
		? view.tables.project.get(workspace.project)?.name
		: undefined;
	const statusNow = useNow(10_000);
	const look = agentLook(agent, statusNow);
	const place = [
		agentStatusText(agent, statusNow),
		t("{{vendor}} on {{device}}", {
			vendor: agentKindName(agent, view.tables.account, view.tables.model_server),
			device,
		}),
		...(project ? [project] : []),
	].join(", ");
	const title = useShownTitle(agent);
	const insets = useSafeAreaInsets();
	const keyboard = useKeyboardShown();
	const list = useRef<FlatList<FeedRow>>(null);
	// Opened for a prompt or a message, the feed waits there instead of the end.
	const follow = useFeedFollow(list, rows, opensAtEnd(message ?? attention, went), folding);
	const found = useFeedFind(agent.id, timeline, rows, list, follow.stop, folding);
	// Your prompts, open with the row at the top of the feed as it opened.
	const [prompts, setPrompts] = useState<{ row: string | undefined } | null>(null);
	const rewind = useRewindSheet(agent.id);
	const exporting = useConversationExport(agent);
	const allows = canAllow(agent);
	useEffect(() => {
		if (allows) void loadPermissions(permissions, source);
	}, [allows, source]);
	const refreshControl = usePullToRefresh(() =>
		Promise.all([source.refreshLinks(null), timeline.reload()])
	);

	const scroll = feedScroll(rows, attention, status !== "loading");
	const { end: toEnd, stop } = follow;
	useEffect(() => {
		if (scroll === null || went === attention) return;
		onWent(attention);
		if (scroll === "end") {
			toEnd(false);
			return;
		}
		stop();
		// From the card's top, so one taller than the feed starts with what it asks.
		list.current?.scrollToIndex({ index: scroll, viewPosition: 0, animated: false });
	}, [scroll, attention, went, onWent, toEnd, stop]);

	const { goTo } = found;
	useEffect(() => {
		if (message === undefined || went === message) return;
		onWent(message);
		goTo(message, () => {
			toEnd(false);
			notifyError(t("Couldn't go to that message in {{title}}.", { title }));
		});
	}, [message, went, onWent, goTo, toEnd, t, title]);

	// The prompt the agent waits on, when the feed has no card for it yet.
	const pending = asking && feedIndexOf(rows, asking.id) < 0 ? asking : undefined;
	// The device that takes the answer says what this phone may answer.
	const lasting = useLetsPhone(pending?.away?.home ?? workspace?.device ?? null);
	const renderItem = useFeedItem(found.goal, folding, stop);
	const observed = agent.control === "observed";
	const headed =
		hasOlder ||
		status === "loading" ||
		Boolean(error) ||
		observed ||
		Boolean(agent.moved?.from);

	return (
		<KeyboardAvoidingView
			style={styles.screen}
			// Padding on Android too: it draws edge to edge, so the keyboard no longer shrinks the window.
			behavior="padding"
			keyboardVerticalOffset={0}
		>
			<Header
				title={title}
				back={back}
				right={
					<>
						<FindButton find={found.find} />
						<AgentMore
							agent={agent}
							onFind={found.find.open}
							onPrompts={() => setPrompts({ row: found.topRow() })}
							onExport={exporting.run}
							onDeleted={back.onPress}
						/>
					</>
				}
				subtitle={
					<PlaceLine
						agent={agent.id}
						look={look}
						place={place}
						onPress={() => navigation.navigate("AgentInfo", { agent: agent.id })}
					/>
				}
			/>
			<FindBar find={found.find} />
			<Strips folded={keyboard}>
				<PullChips agent={agent} />
				<Automations agent={agent} />
				<LeaseChips agent={agent.id} bar />
				<ForwardChips agent={agent} />
				<SkillsChip agent={agent.id} />
				<ControlChips agent={agent.id} />
				<RunChipBar agent={agent.id} />
				{exporting.loading ? <ExportBar /> : null}
				<ConnectionBanner />
				<PortOffers agent={agent} />
			</Strips>
			<View style={[styles.feed, keyboard ? null : styles.feedRoom]}>
				<FindProvider store={found.find.store}>
					<FeedProvider
						agent={agent}
						device={device}
						store={timeline.store}
						onRewind={rewind.ask}
					>
						<FlatList
							ref={list}
							data={rows}
							keyExtractor={(row) => row.id}
							contentContainerStyle={styles.content}
							renderItem={renderItem}
							// Rows are short, so a screen holds many of them.
							initialNumToRender={24}
							onViewableItemsChanged={found.onViewableItemsChanged}
							ListHeaderComponent={
								<View style={[styles.head, headed ? styles.headed : null]}>
									{hasOlder ? (
										<Pressable
											accessibilityRole="button"
											disabled={loadingOlder}
											onPress={timeline.loadOlder}
											style={styles.olderButton}
										>
											<Text style={styles.older}>
												{loadingOlder
													? t("Loading")
													: t("Load earlier activity")}
											</Text>
										</Pressable>
									) : null}
									{status === "loading" ? (
										<Text style={styles.note}>{t("Loading")}</Text>
									) : null}
									{error ? <Text style={styles.failed}>{error}</Text> : null}
									<MovedBanner agent={agent} way="from" />
									{observed && !hasOlder ? (
										<Divider icon={null}>
											{t(
												"Started in a terminal at {{time}}. History comes from the session file.",
												{ time: formatClock(agent.started_at) }
											)}
										</Divider>
									) : null}
								</View>
							}
							ListFooterComponent={
								<>
									{pending ? (
										<View style={styles.pending}>
											{isAction(pending) ? (
												<ActionEventCard
													event={pending}
													agent={agent.id}
													vendor={agent.vendor}
												/>
											) : (
												<AttentionCard
													key={pending.id}
													prompt={promptWithoutCard(pending)}
													vendor={agent.vendor}
													place={device}
													lasting={lasting}
													readOnly={observed}
												/>
											)}
										</View>
									) : null}
									{observed && agent.link.state === "down" ? (
										<View style={styles.pending}>
											<Divider icon={null}>
												{agent.link.since !== null
													? t(
															"Session in the terminal ended at {{time}}",
															{
																time: formatClock(agent.link.since),
															}
														)
													: t("Session in the terminal ended")}
											</Divider>
										</View>
									) : null}
								</>
							}
							{...follow.props}
							onScrollToIndexFailed={({ index: at, averageItemLength }) => {
								list.current?.scrollToOffset({
									offset: at * averageItemLength,
									animated: false,
								});
								setTimeout(
									() =>
										list.current?.scrollToIndex({
											index: at,
											viewPosition: found.placeOf(rows[at]?.id),
										}),
									100
								);
							}}
							keyboardShouldPersistTaps="handled"
							keyboardDismissMode="interactive"
							refreshControl={refreshControl}
						/>
					</FeedProvider>
				</FindProvider>
				{/* After the list, so it draws over the feed and takes the tap. */}
				{follow.away ? (
					<Latest fresh={rowsSince(follow.away, rows)} onPress={() => toEnd()} />
				) : null}
			</View>
			{/* The keyboard covers the home indicator, so its inset applies only while it's down. */}
			<View style={[styles.foot, { paddingBottom: keyboard ? 0 : insets.bottom }]}>
				<Strips folded={keyboard}>
					<CloneBanner workspace={agent.workspace} />
					<MovedBanner agent={agent} way="to" />
					<MakingBanner agent={agent.id} />
					{observed ? null : <ResumeBanner agent={agent} />}
					{observed ? null : <RunawayCard agent={agent} />}
					<WorktreeSetup
						agent={agent}
						timeline={timeline.store}
						onShow={(item) => goTo({ item, position: 0 }, () => {})}
					/>
				</Strips>
				{hasComposer(agent) ? (
					<Composer
						key={agent.id}
						agent={agent}
						device={device}
						queued={queued}
						folded={keyboard}
					/>
				) : (
					<OutsideBanner agent={agent} device={device} />
				)}
			</View>
			{rewind.sheet}
			<PromptsSheet
				timeline={timeline}
				rows={rows}
				top={prompts}
				onClose={() => setPrompts(null)}
				onJump={(row) => {
					if (row === "end") {
						toEnd();
						return;
					}
					stop();
					list.current?.scrollToIndex({ index: row, viewPosition: 0 });
				}}
			/>
		</KeyboardAvoidingView>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	feed: { flex: 1 },
	// Enough for a prompt's card: what it asks, where, and its buttons.
	feedRoom: { minHeight: 240 },
	strips: { flexGrow: 0, flexShrink: 1 },
	folded: { display: "none" },
	foot: { flexShrink: 1 },
	content: { paddingHorizontal: 14, paddingVertical: 14 },
	pending: { marginTop: 12 },
	gone: { padding: 16 },
	head: { gap: 10 },
	headed: { marginBottom: 12 },
	olderButton: { minHeight: 44, justifyContent: "center" },
	older: { color: color.primary, fontSize: size.small },
	note: { color: color.mutedForeground, fontSize: size.meta },
	failed: { color: color.errorText, fontSize: size.meta },
});
