// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "@maxhq/shared/i18n";

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { StyleSheet, Text, TextInput, type TextInputInstance, View } from "react-native";
import { useStore } from "zustand";

import { takesAgentAccess } from "@maxhq/shared/agent-access/grant";
import {
	type ControlAsk,
	controlPlan,
	giveControl,
	type PillHolder,
	type PillLevel,
	pillLevels,
	sentLevels,
	toggled,
} from "@maxhq/shared/agent-access/pill-level";
import { keep, keptValue, useKept } from "@maxhq/shared/agent-view/kept";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type {
	Agent,
	AgentId,
	CommandRun,
	ControlUntil,
	DeviceId,
	Permission,
	SendMode,
	TimelineItem,
} from "@maxhq/shared/bindings";
import { clearToSend } from "@maxhq/shared/composer/clear-to-send";
import { agentCommands } from "@maxhq/shared/composer/commands";
import {
	COMPACT_INPUT,
	compactOfferText,
	useCompactOffer,
} from "@maxhq/shared/composer/compact-offer";
import { imageNote } from "@maxhq/shared/composer/images";
import { useLeadLine } from "@maxhq/shared/composer/lead-line";
import { type Rewound, takenBack, untouched } from "@maxhq/shared/composer/rewound";
import {
	attempt,
	type ComposerAction,
	failureOf,
	nowMode,
	placeholderFor,
	type QueuedMessage,
	sendingActivity,
	turnOf,
	waitingMessages,
} from "@maxhq/shared/composer/send";
import { factsOfStaged, type StagedFile, takesFiles } from "@maxhq/shared/composer/staging";
import type { ActionResult } from "@maxhq/shared/data/source";
import { agentPillOf } from "@maxhq/shared/pills/agent-pill";
import { fileNumbers, markedText, type Segment } from "@maxhq/shared/pills/draft";
import { shownItems } from "@maxhq/shared/pills/git-pills";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import type { SentInput } from "@maxhq/shared/pills/sent";
import type { TriggerKind } from "@maxhq/shared/pills/trigger";
import { agreeToSend } from "@maxhq/shared/settings/auto-mode";
import type { TimelineStore } from "@maxhq/shared/timeline/store";
import { notePillBlocked } from "@maxhq/shared/view/notes";
import { isConnected, modelsOf } from "@maxhq/shared/view/select";

import type { Screens } from "../../navigation";
import { useServices, useSteadyView } from "../../services";
import { color, font, size } from "../../theme";
import { Button } from "../../ui/Button";
import { CircleStop } from "../../ui/glyphs";
import { AttachClip, AttachStrip, RowButton } from "../composer/AttachStrip";
import { useAttach } from "../composer/choose-files";
import { type Box, boxOf } from "../composer/box";
import { ControlConfirm } from "../composer/ControlConfirm";
import {
	draftKeys,
	draftOfFragment,
	EMPTY_DRAFT,
	filled,
	fragmentOf,
	type PhoneDraft,
	queuedDraft,
	queuedFiles,
	queuedInput,
	wholeOf,
	withRestored,
} from "../composer/draft";
import { controlPills, readOnlyLines } from "../composer/levels";
import { openBox, sendFromBox } from "../composer/open-boxes";
import { usePillField } from "../composer/PillField";
import { PillLevels } from "../composer/PillLevels";
import { heldFiles, withRewound } from "../composer/rewound";
import { sendDraft } from "../composer/send";
import { whileSending } from "../composer/sending";
import { useLetsPhone } from "../phone/everything";
import { askAutoDefault, autoConsent } from "./auto-consent";
import {
	canSend,
	commandLine,
	composeActivity,
	draftKey,
	otherSend,
	rewoundKey,
	sendLabel,
	sendMode,
	stopsBeside,
	stopsTurn,
} from "./compose";
import { useControlPages } from "./control-pages";
import { MemoryStrip } from "./MemoryStrip";
import { commandOffers } from "./more";
import { QueuedList } from "./Queued";
import { savedDrafts } from "./saved-drafts";
import { busySendPref } from "./send-pref";
import { SwitchPill } from "./SwitchPill";

/** The words that open a menu in the box, as on the desktop. */
const KINDS: readonly TriggerKind[] = ["path", "git-item", "skill", "command"];

/** The draft the phone saved for `agent`, with its files and pull requests back in `box`. */
const savedDraft = (box: Box, agent: AgentId): PhoneDraft => {
	const fragment = savedDrafts.get(agent);
	if (!fragment) return EMPTY_DRAFT;
	const restored = draftOfFragment(fragment);
	box.staging.getState().restore(fragment.files);
	box.gitPills.getState().seed(restored.gitItems);
	return restored.draft;
};

/**
 * The box under an agent's output, bordered as the desktop's, with the send
 * button inside it and the messages that wait for the turn above it. Once
 * you type, a second button beside it steers or queues, whichever the send
 * button doesn't, while a turn runs, and skips the prompt while one waits,
 * and Stop moves beside the paperclip.
 * The paperclip adds photos, videos and files, which show in a strip above
 * the words, and `@`, `#` and `$` put in pills as the desktop's box does. `/`
 * as the first word lists the agent's own commands; `/model`, `/effort`
 * and `/permissions` open the pages More opens, and `/clear` or `/new`
 * opens New agent. What
 * you write stays with the agent until it goes, pills and files too, and
 * the phone saves it, so it comes back after a restart. The message you took
 * the agent back to comes back here, before what you were typing. Coming
 * back to a large conversation that isn't cached anymore, it offers to
 * compact first.
 */
export const Composer = ({
	agent,
	device,
	queued,
	timeline,
	folded,
	onFocused,
}: {
	agent: Agent;
	device: string;
	/** The agent's messages that wait for the turn to end. */
	queued: readonly TimelineItem[];
	/** The agent's timeline, which says whether it was just compacted. */
	timeline: TimelineStore;
	/** Whether only the box shows, as while the keyboard takes half the screen. */
	folded: boolean;
	/** Hears whether the box has the focus. */
	onFocused: (focused: boolean) => void;
}) => {
	const { t, language } = useI18n();

	const services = useServices();
	const { source } = services;
	const view = useSteadyView();
	// An agent that waits only on an action you do has no turn to queue
	// behind or skip, so a message goes in at once as a new turn.
	const activity = composeActivity(view, agent);
	const sends = sendingActivity(agent, activity);
	// Where the agent runs, where its files stage and its pills point.
	const home = agentDevice(view, agent);
	const on = home ?? ("" as DeviceId);
	// A Control pill needs a device that lets this phone give control.
	const lets = useLetsPhone(home);
	const holder: PillHolder = { agent: agent.id, device: home, lets };
	const box = useMemo(() => boxOf(source, agent.id, on), [agent.id, on, source]);
	const { staging, gitPills } = box;
	// What you wrote while the app ran, or else what the phone saved before.
	const [first] = useState(
		() => keptValue<PhoneDraft | null>(draftKey(agent.id), null) ?? savedDraft(box, agent.id)
	);
	const [draft, keepDraft] = useKept<PhoneDraft>(draftKey(agent.id), first);
	const files = useStore(staging, (state) => state.files);
	const gitState = useStore(gitPills);
	// The draft as the last change left it, for a pick that ends after it.
	const latest = useRef(draft);
	useLayoutEffect(() => {
		latest.current = draft;
	}, [draft]);
	// The Control pills a send would grant, while the box asks about them.
	const [asking, setAsking] = useState<{
		readonly asks: readonly ControlAsk[];
		readonly mode: SendMode;
	} | null>(null);
	const [until, setUntil] = useState<ControlUntil>("revoked");
	/** What undoing the last rewind takes out of the box, while there's something. */
	const rewoundNow = useCallback(
		() => keptValue<Rewound<PhoneDraft> | null>(rewoundKey(agent.id), null),
		[agent.id]
	);
	const hold = useCallback(
		(next: PhoneDraft) => {
			latest.current = next;
			keepDraft(next);
			// Once you change the box, what a rewind put there is yours.
			const rewound = rewoundNow();
			if (rewound && !untouched(rewound, next)) keep(rewoundKey(agent.id), null);
			staging.getState().keepOnly(heldFiles(next, rewound));
		},
		[agent.id, keepDraft, rewoundNow, staging]
	);
	const setDraft = (next: PhoneDraft) => {
		// A change to the message asks again at the next send.
		setAsking(null);
		hold(next);
	};

	// The phone saves the draft as it changes, with each file once it's ready.
	useEffect(() => {
		savedDrafts.save(
			agent.id,
			fragmentOf(draft, files, on, shownItems(gitState, markedText(wholeOf(draft))))
		);
	}, [agent.id, draft, files, gitState, on]);

	const [sending, setSending] = useState(false);
	const [waitingFiles, setWaitingFiles] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// Messages taken back, until the timeline drops them, and those on their way back.
	const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
	const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
	const waiting = useMemo(() => waitingMessages(queued, hidden), [queued, hidden]);
	const open = canSend(activity);
	const pick = useStore(busySendPref, (s) => s.pick);
	const full = filled(draft);
	const stop = stopsTurn(activity, full);
	const other = otherSend(sends, pick, full);
	const { label, hint } = stop ? { label: t("Stop"), hint: null } : sendLabel(sends, pick);

	const ownProject = view.tables.workspace.get(agent.workspace)?.project ?? null;
	const factsOf = (key: string) => {
		const file = staging.getState().files.find((each) => each.key === key);
		return file && factsOfStaged(file);
	};
	const levels = pillLevels(view, draft.segments, holder, language);
	const levelsOf = (segments: readonly Segment[]): PillLevel[] =>
		pillLevels(services.view.getState().view, segments, holder, language);
	const inputRef = useRef<TextInputInstance>(null);
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const controlPages = useControlPages(agent);
	// The commands the agent's CLI offers, and the pages More opens in place
	// of its own `/model`, `/effort` and `/permissions`, so MaxHQ and the CLI
	// keep the same setting.
	const commands = useMemo(() => agentCommands(view, agent.id), [view, agent.id]);
	const offers = useMemo(() => commandOffers(view, agent), [view, agent]);
	const onCommand = (run: Exclude<CommandRun, "text">) => {
		if (run !== "new_agent") return controlPages.open(run);
		navigation.navigate("NewAgent", ownProject === null ? undefined : { project: ownProject });
	};
	const field = usePillField({
		ref: inputRef,
		segments: draft.segments,
		onChange: (segments) => setDraft({ segments, loose: latest.current.loose }),
		factsOf,
		gitPills,
		agent: agent.id,
		kinds: KINDS,
		onPath:
			home === null
				? null
				: (path): Segment[] => [
						{
							type: "pill",
							pill: {
								type: "attachment",
								key: staging.getState().addFound(agent.id, home, path),
							},
						},
					],
		agentsOn: null,
		notes: notePillBlocked(view, on) === null ? { own: ownProject, only: false } : null,
		agentPill: (other) => agentPillOf(view, other, on),
		controls: controlPills(levels),
		commands,
		offers,
		onCommand,
	});

	/**
	 * A message that went to the agent as a draft again. Its files are still
	 * in the agent's folder.
	 */
	const draftOfSent = (message: SentInput): PhoneDraft => {
		const keyOf = new Map(
			queuedFiles(message).map((ref) => [
				ref.id,
				staging.getState().addReady(ref, { agent: agent.id, device: on, path: ref.path }),
			])
		);
		const restored = queuedDraft(message, (id) => keyOf.get(id) ?? id);
		gitPills.getState().seed(restored.gitItems);
		return restored.draft;
	};

	/** Puts a draft in the box in place of what's there. The word at its end opens no menu. */
	const show = (next: PhoneDraft) => {
		setDraft(next);
		field.shutAt(next.segments);
	};

	/**
	 * Puts the message you took the agent back to in the box, or takes it out
	 * again with null, once that's undone and unless you changed it.
	 */
	const takeRewound = (message: SentInput | null) => {
		const last = rewoundNow();
		if (message === null) {
			const before = takenBack(last, latest.current);
			keep(rewoundKey(agent.id), before ? (last?.earlier ?? null) : null);
			if (before) show(before);
			return;
		}
		const { draft, rewound } = withRewound(draftOfSent(message), latest.current, last);
		keep(rewoundKey(agent.id), rewound);
		show(draft);
	};

	// Quotes sent here from a message, now and later, go in at the caret.
	// Text, such as comments on the agent's changes, goes after the draft,
	// and the message you took the agent back to before it.
	const takeQuotes = useEffectEvent(() => {
		const taken = quoteInbox.take(agent.id);
		for (const { rewound } of taken) if (rewound !== undefined) takeRewound(rewound);
		const quotes = taken.flatMap(({ quote }) => (quote ? [quote] : []));
		const texts = taken.flatMap(({ text }) => text ?? []);
		if (quotes.length > 0)
			field.insert(
				quotes.flatMap((quote, index): Segment[] => [
					...(index > 0 ? [{ type: "text", text: " " } as const] : []),
					{ type: "pill", pill: quote },
				])
			);
		if (texts.length > 0) field.append(texts.join("\n\n"));
		if (taken.some(({ focus }) => focus)) inputRef.current?.focus();
	});
	useEffect(() => {
		takeQuotes();
		const unwatch = quoteInbox.watch(agent.id, () => takeQuotes());
		// Replies offer Quote while this box shows.
		const shut = openBox(agent.id);
		return () => {
			unwatch();
			shut();
		};
	}, [agent.id]);

	/** Runs an action and shows why it failed, if it did. Returns whether it went through. */
	const run = async (
		what: ComposerAction,
		action: () => Promise<ActionResult>
	): Promise<boolean> => {
		setError(null);
		const failure = failureOf(await attempt(action), what);
		setError(failure);
		return failure === null;
	};

	/** What says that a sub-agent's messages go to its lead, which takes them. */
	const { line: leadLine, onSent } = useLeadLine(services.view, agent);

	const compaction = useCompactOffer(services.view, agent, timeline);
	const [compacting, setCompacting] = useState(false);
	/** Compacts the conversation, and leaves your draft in the box for after it. */
	const compact = async () => {
		setCompacting(true);
		if (await run("compact", () => source.sendInput(agent.id, COMPACT_INPUT, "queue")))
			compaction.close();
		setCompacting(false);
	};

	/**
	 * The agents a send's Control pills would give control of, which it asks
	 * about first. Control a grant already gives needs no asking, so the
	 * grants are read when the view alone can't tell.
	 */
	const asksFor = async (segments: readonly Segment[]): Promise<readonly ControlAsk[]> => {
		const asks = (permissions: readonly Permission[]) =>
			controlPlan(services.view.getState().view, permissions, holder, segments, language)
				.asks;
		const first = asks([]);
		if (first.length === 0) return first;
		const read = await source.listPermissions(null).catch(() => null);
		return asks(read?.status === "ok" ? read.data : []);
	};

	/**
	 * Sends the message as `mode` says, once the device is in reach, as it
	 * isn't yet right after the app opens. A Control pill not held yet asks
	 * first; once you allow it, `allowed` is granted before the message goes,
	 * and a refusal keeps the message in the box.
	 */
	const press = async (mode: SendMode, allowed: readonly ControlAsk[] | null = null) => {
		if (sending) return;
		setSending(true);
		// The agent's screen keeps this box until the send ends.
		const done = sendFromBox(agent.id);
		try {
			if (stop) {
				await run("stop", () => source.interrupt(agent.id));
				return;
			}
			const now = latest.current;
			if (!filled(now)) return;
			setError(null);
			const viewNow = () => services.view.getState().view;
			if (home !== null) {
				const clear = await whileSending(agent, async () => {
					const why = await clearToSend(services.view, agent.id, home, mode);
					return { sent: why === null, failure: why };
				});
				if (!clear.sent) {
					setError(clear.failure);
					return;
				}
			}
			if (allowed === null) {
				const asks = await asksFor(now.segments);
				if (asks.length > 0) {
					setUntil("revoked");
					setAsking({ asks, mode });
					return;
				}
			} else if (allowed.length > 0 && home !== null) {
				const refused = await giveControl(
					source,
					viewNow(),
					agent.id,
					home,
					allowed,
					until
				);
				if (refused !== null) {
					setError(refused);
					return;
				}
			}
			// Each agent pill names its level, and Control only where it may.
			// A maxd from before levels gets its pills as they were.
			const control = new Set(
				levelsOf(now.segments)
					.filter((each) => each.level === "control")
					.map((each) => each.pill.agent)
			);
			const segments =
				home !== null && takesAgentAccess(viewNow(), home)
					? sentLevels(now.segments, language, control)
					: now.segments;
			const { sent, failure } = await sendDraft(
				{
					source,
					view: viewNow,
					agent: agent.id,
					device: on,
					ownProject,
					staging,
					gitPills,
					// An Auto you didn't pick, as the device's default, asks first.
					agree: () => agreeToSend(agent, autoConsent, askAutoDefault, source, viewNow()),
					onWait: setWaitingFiles,
					keepOn: (rest) => whileSending(agent, rest),
				},
				{ ...now, segments },
				mode
			);
			if (sent) {
				onSent();
				setDraft(EMPTY_DRAFT);
				field.shutAt([]);
			}
			setError(failure);
		} finally {
			setSending(false);
			done();
		}
	};

	const attach = useAttach({
		staging,
		uploads: () => takesFiles(services.view.getState().view, on),
		onAdded: (added) => {
			const now = latest.current;
			setDraft({ ...now, loose: [...now.loose, ...added] });
		},
		onFailure: setError,
	});

	// The strip's X keeps one callback, so its files draw again only when they change.
	const removeFile = useCallback(
		(key: string) => {
			const now = latest.current;
			hold({ ...now, loose: now.loose.filter((each) => each !== key) });
		},
		[hold]
	);

	const mark = (id: string, on: boolean, set: typeof setPending) =>
		set((current) => {
			const next = new Set(current);
			if (on) next.add(id);
			else next.delete(id);
			return next;
		});

	const remove = async (message: QueuedMessage) => {
		mark(message.id, true, setPending);
		if (await run("unqueue", () => source.cancelQueued(agent.id, message.id)))
			mark(message.id, true, setHidden);
		mark(message.id, false, setPending);
	};

	/** Puts a message the queue gave back in the box, before anything already there. */
	const restore = (message: QueuedMessage) =>
		show(withRestored(draftOfSent(message), latest.current));

	const edit = async (message: QueuedMessage) => {
		mark(message.id, true, setHidden);
		if (await run("unqueue", () => source.cancelQueued(agent.id, message.id))) restore(message);
		else mark(message.id, false, setHidden);
	};

	/** Steers a queued message into the turn, or sends it now past the prompts that wait. */
	const steerNow = async (message: QueuedMessage) => {
		const mode = nowMode(turnOf(sends));
		if (mode === null) return;
		const action = mode === "steer" ? "steer" : "send";
		mark(message.id, true, setPending);
		if (await run(action, () => source.cancelQueued(agent.id, message.id))) {
			mark(message.id, true, setHidden);
			const steered = await run(action, () =>
				source.sendInput(agent.id, queuedInput(message), mode)
			);
			// Keep the words, since the queue no longer has them.
			if (!steered) restore(message);
		}
		mark(message.id, false, setPending);
	};

	const whole = wholeOf(draft);
	const numbers = fileNumbers(whole, factsOf);
	const strip = draft.loose.flatMap((key): StagedFile[] => {
		const file = files.find((each) => each.key === key);
		return file ? [file] : [];
	});
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	const mine = draftKeys(draft);
	const note = files.some(
		(file) => mine.has(file.key) && (file.ref?.kind ?? file.kind) === "image"
	)
		? imageNote(account, agent.model, modelsOf(view, account))
		: null;
	const busy = !open || sending;
	// A message on its way waits for the device's link.
	const away = sending && home !== null && !isConnected(view, home);
	const picked = commandLine(markedText(draft.segments), commands.commands);

	return (
		<View style={styles.bar}>
			{folded ? null : (
				<>
					<MemoryStrip agent={agent} />
					<SwitchPill agent={agent} onAsk={controlPages.switchNow} />
					<QueuedList
						messages={waiting}
						now={nowMode(turnOf(sends))}
						pending={pending}
						agent={agent}
						onSteer={(message) => void steerNow(message)}
						onEdit={(message) => void edit(message)}
						onRemove={(message) => void remove(message)}
					/>
				</>
			)}
			{error ? <Text style={styles.failed}>{error}</Text> : null}
			{asking ? (
				<ControlConfirm
					holder={agent.title}
					asks={asking.asks}
					until={until}
					onUntil={setUntil}
					onAllow={() => {
						setAsking(null);
						void press(asking.mode, asking.asks);
					}}
					onCancel={() => setAsking(null)}
				/>
			) : null}
			{field.menu}
			<View style={styles.box}>
				{leadLine ? (
					<Text
						accessibilityLiveRegion="polite"
						numberOfLines={1}
						style={styles.offerText}
					>
						{leadLine.before}
						<Text
							accessibilityRole="link"
							style={styles.lead}
							onPress={() =>
								navigation.navigate("Agent", { agent: leadLine.lead.id })
							}
						>
							{leadLine.lead.title}
						</Text>
						{leadLine.after}
					</Text>
				) : null}
				{compaction.tokens !== null ? (
					<View style={styles.offer}>
						<Text accessibilityLiveRegion="polite" style={styles.offerText}>
							{compactOfferText(compaction.tokens)}
						</Text>
						<View style={styles.offerAnswers}>
							<Button label={t("Not now")} small onPress={compaction.close} />
							<Button
								label={t("Compact")}
								tone="primary"
								small
								disabled={compacting || busy}
								onPress={() => void compact()}
							/>
						</View>
					</View>
				) : null}
				<AttachStrip
					files={strip}
					numbers={numbers}
					disabled={sending}
					onRemove={removeFile}
					onStopWaiting={attach.onStopWaiting}
				/>
				{note ? <Text style={styles.note}>{note}</Text> : null}
				<PillLevels
					levels={levels}
					lines={readOnlyLines(view, levels)}
					disabled={busy}
					onToggle={(index) => {
						const now = latest.current;
						setDraft({
							...now,
							segments: toggled(now.segments, levelsOf(now.segments), index),
						});
					}}
				/>
				<TextInput
					ref={inputRef}
					style={styles.input}
					onChangeText={(text) => {
						compaction.onUse();
						field.input.onChangeText(text);
					}}
					onFocus={() => {
						compaction.onUse();
						onFocused(true);
					}}
					onBlur={() => onFocused(false)}
					onSelectionChange={field.input.onSelectionChange}
					editable={!busy}
					multiline
					placeholder={placeholderFor(
						sends,
						agent.title,
						device,
						leadLine?.lead.title ?? null
					)}
					placeholderTextColor={color.subtleForeground}
					accessibilityLabel={t("Message")}
				>
					{field.input.children}
				</TextInput>
				<View style={styles.row}>
					<AttachClip
						disabled={busy || home === null || attach.going}
						onPress={attach.open}
					/>
					{stopsBeside(activity, full) ? (
						<RowButton
							label={t("Stop")}
							onPress={() => void run("stop", () => source.interrupt(agent.id))}
						>
							<CircleStop size={18} strokeWidth={1.8} color={color.errorText} />
						</RowButton>
					) : null}
					<Text
						style={[
							styles.hint,
							!away && !waitingFiles && picked !== null && styles.picked,
						]}
						numberOfLines={1}
					>
						{away
							? t("Sends once {{device}} is connected", { device })
							: waitingFiles
								? t("Sends when the files are ready")
								: (picked ?? hint ?? "")}
					</Text>
					{other ? (
						<Button
							label={other.label}
							hint={other.hint}
							small
							disabled={busy || attach.going}
							onPress={() => void press(other.mode)}
						/>
					) : null}
					<Button
						label={label}
						tone={stop ? "secondary" : "primary"}
						small
						// What you picked and is still on its way goes with the message.
						disabled={busy || (!stop && (!full || attach.going))}
						onPress={() => void press(sendMode(sends, pick))}
					/>
				</View>
			</View>
			{controlPages.effortDialog}
		</View>
	);
};

const styles = StyleSheet.create({
	bar: { backgroundColor: color.background, paddingHorizontal: 10, paddingVertical: 8, gap: 6 },
	box: {
		borderColor: color.input,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 10,
		backgroundColor: color.subpanel,
		paddingHorizontal: 12,
		paddingTop: 10,
		paddingBottom: 8,
		gap: 6,
	},
	offer: {
		gap: 8,
		paddingBottom: 8,
		borderBottomWidth: StyleSheet.hairlineWidth,
		borderBottomColor: color.border,
	},
	offerText: { color: color.mutedForeground, fontSize: size.meta, lineHeight: 17 },
	lead: { color: color.primary },
	offerAnswers: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
	input: {
		minHeight: 36,
		maxHeight: 120,
		padding: 0,
		color: color.foreground,
		fontSize: size.body,
		lineHeight: 20,
	},
	row: { flexDirection: "row", alignItems: "center", gap: 8 },
	hint: { flex: 1, color: color.subtleForeground, fontSize: size.tiny },
	picked: { fontFamily: font.mono },
	note: { color: color.mutedForeground, fontSize: size.tiny },
	failed: { color: color.errorText, fontSize: size.meta },
});
