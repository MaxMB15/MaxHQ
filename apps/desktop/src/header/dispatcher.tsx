// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The dispatch box in the header and the panel that drops from it. You ask
// in plain words, with files, pictures and pills as a message to an agent
// takes them, and the dispatcher, an agent on this Mac that can only read,
// answers in the panel, asks what it needs to know, and hands back a plan.
// The files you gave it go along to the agents it starts and messages, and
// each item of a plan shows which. Nothing in a plan runs until you confirm
// it, with Enter or the Confirm button, and Esc dismisses it. Once a plan
// runs, each item says how it went and links to the agent or task it made,
// and a failed item stops the rest. Each conversation is a chat, and Chats
// lists them to go back to.

import { useI18n } from "@maxhq/shared/i18n";

import { ListChecks } from "lucide-react";
import {
	type KeyboardEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useStore } from "zustand";

import { ItemBodyView } from "@/agent-view/item-row";
import { AnswerField, type AnswerFieldHandle, type FieldFiles } from "@/composer/answer-field";
import { type AttachmentsStore, chipFiles, createAttachments } from "@/composer/attachments";
import { useTimeline } from "@/agent-view/use-timeline";
import { openAgent } from "@/app/open-agent";
import { useServices, useView } from "@/app/services";
import { useMeantKeys, useSettled } from "@/lib/meant-keys";
import { tourMark } from "@/tour/mark";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import type { Agent, AttentionAnswer, AttentionId, InlineRef } from "@maxhq/shared/bindings";
import {
	conversationItems,
	isWorking,
	noConversationHint,
	PLAN_WAITS,
	WAITING_HINT,
	WORKING_HINT,
} from "@maxhq/shared/dispatch/conversation";
import { readyRequest, takesDispatcherFiles } from "@maxhq/shared/dispatch/files";
import {
	ask,
	confirm,
	type DispatchFlow,
	dispatchFlowOf,
	dismiss,
	draftFileKeys,
	hasPanel,
	setDraft,
	shownPlan,
	startOver,
	talkingTo,
} from "@maxhq/shared/dispatch/flow";
import { dispatcherTitle } from "@maxhq/shared/dispatch/plan";
import { dispatcherDevice } from "@maxhq/shared/dispatch/reach";
import { enterAction } from "@maxhq/shared/dispatch/field";
import { ANY_PLACE, takesAnswerPills } from "@maxhq/shared/pills/answer";
import type { Draft } from "@maxhq/shared/pills/draft";
import { imageNote } from "@maxhq/shared/composer/images";
import { linkForDevice, modelsOf } from "@maxhq/shared/view/select";

import { useDispatcherPanel } from "./dispatcher-panel";
import { useDispatcherAccount } from "./dispatcher-prefs";
import { ChatButtons, ChatsList, inDialog, MovedBar, useChatPanel } from "./dispatcher/chats";
import { PlanView, Results } from "./dispatcher/plan";

/** A quiet button in the panel's top bar. */
const QUIET =
	"h-[26px] rounded-[6px] px-2 text-[12px] text-secondary-foreground enabled:hover:bg-secondary disabled:opacity-50";

const noSubAgents = () => {};

/**
 * The conversation so far, scrolled to its newest item: what was said, what
 * it asks, and what went wrong. Its reading and tool calls stay in the full
 * pane.
 */
const Conversation = ({ agent }: { agent: Agent }) => {
	const { t } = useI18n();

	const { source } = useServices();
	const timeline = useTimeline(agent.id);
	const rows = useStore(timeline.store, (s) => s.rows);
	const items = useStore(timeline.store, (s) => s.items);
	const shown = useMemo(() => conversationItems(rows, items), [rows, items]);
	const answer = useCallback(
		(attention: AttentionId, value: AttentionAnswer, refs?: readonly InlineRef[]) =>
			source.answer(attention, value, refs),
		[source]
	);
	const row = useMemo<RowContext>(
		() => ({
			agent: agent.id,
			vendor: agent.vendor,
			timeline: timeline.store,
			readOnly: false,
			remote: false,
			answer,
			subAgentsShown: false,
			toggleSubAgents: noSubAgents,
		}),
		[agent.id, agent.vendor, timeline.store, answer]
	);
	const scroller = useRef<HTMLDivElement>(null);
	const last = shown.at(-1);
	useLayoutEffect(() => {
		const el = scroller.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [last]);
	return (
		<div
			ref={scroller}
			role="log"
			aria-label={t("Conversation")}
			className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 select-text"
		>
			<RowProvider value={row}>
				{shown.map((item) => (
					<div key={item.id} className="min-w-0">
						<ItemBodyView item={item} />
					</div>
				))}
			</RowProvider>
			{isWorking(agent) ? (
				<p className="text-[12px] text-muted-foreground">{WORKING_HINT}</p>
			) : null}
		</div>
	);
};

/** The files of what you're writing to the dispatcher, which last as long as the draft does. */
const drafts = new WeakMap<DispatchFlow, AttachmentsStore>();

const filesOf = (flow: DispatchFlow): AttachmentsStore => {
	let files = drafts.get(flow);
	if (!files) {
		files = createAttachments();
		drafts.set(flow, files);
	}
	return files;
};

/** The box in the header, and the panel under it while you use it. */
export const DispatchBox = () => {
	const { t } = useI18n();

	const services = useServices();
	const flow = dispatchFlowOf(services.source);
	const state = useStore(flow.store);
	const { text, refs, busy, note, ran, waiting } = state;
	const mac = useView((s) => dispatcherDevice(s.view));
	const pills = useView((s) => (mac ? takesAnswerPills(s.view, mac) : false));
	const takesFiles = useView((s) => takesDispatcherFiles(s.view, mac));
	const remote = useView(
		(s) => mac !== null && linkForDevice(s.view, mac)?.route.type !== "local"
	);
	const attachments = filesOf(flow);
	const files = useMemo(
		(): FieldFiles | undefined =>
			mac !== null && takesFiles
				? { attachments, device: mac, target: remote ? { type: "device" } : null }
				: undefined,
		[attachments, mac, remote, takesFiles]
	);
	const account = useDispatcherAccount();
	const servers = useView((s) => s.view.tables.model_server);
	const dispatcher = useView((s) => (mac ? s.view.tables.dispatcher.get(mac) : undefined));
	const talking = useView((s) => talkingTo(s.view, state, dispatcher));
	const plan = shownPlan(state, dispatcher);
	const [open, setOpen] = useDispatcherPanel();
	const [focused, setFocused] = useState(false);
	const box = useRef<HTMLDivElement>(null);
	const input = useRef<AnswerFieldHandle>(null);
	const chats = useChatPanel(flow, mac, setOpen);

	const send = () => {
		if (!text.trim() || busy) return;
		setOpen(true);
		chats.setListing(false);
		const ready =
			files &&
			((draft: Draft) =>
				readyRequest(
					{
						source: services.source,
						view: () => services.view.getState().view,
						device: files.device,
						files: chipFiles(attachments),
					},
					draft
				));
		void ask(flow, { device: mac, account: account?.id ?? null, pills, ready });
	};

	const confirmPlan = () => void confirm(flow, mac, plan);

	const dismissPlan = () => void dismiss(flow, mac, plan);

	// A plan that shows up as you press a key isn't what the key was for.
	const planRead = useSettled(open ? plan?.id : null);
	const { guard } = useMeantKeys<HTMLElement>();

	const newConversation = () => {
		startOver(flow);
		chats.setListing(false);
		input.current?.focus();
	};

	// A click anywhere else closes the panel. The conversation carries on.
	useEffect(() => {
		if (!open) return;
		const onDown = (e: PointerEvent) => {
			if (!box.current?.contains(e.target as Node) && !inDialog(e.target)) setOpen(false);
		};
		document.addEventListener("pointerdown", onDown);
		return () => document.removeEventListener("pointerdown", onDown);
	}, [open, setOpen]);

	// Esc dismisses the plan, or with none closes the panel.
	const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
		// The field's menu takes its own Escape.
		if (e.key !== "Escape" || !open || e.defaultPrevented) return;
		e.preventDefault();
		if (e.repeat) return;
		if (plan) {
			if (planRead()) dismissPlan();
		} else {
			setOpen(false);
			input.current?.blur();
		}
	};

	const shown = open && (hasPanel(state, talking) || chats.listing);
	const picture = useStore(attachments, ({ chips }) => {
		const keys = new Set(draftFileKeys(state));
		return chips.some((chip) => chip.kind === "image" && keys.has(chip.key));
	});
	// A model that reads no pictures gets each as its file.
	const hint = useView((s) =>
		picture ? imageNote(account, talking?.model ?? null, modelsOf(s.view, account)) : null
	);

	const onEnter = () => {
		setOpen(true);
		const action = enterAction(text, plan !== null);
		if (action === "send") send();
		else if (action === "confirm" && planRead()) confirmPlan();
	};

	// The field stays open while the panel is, so the panel holds still
	// under the pointer when a click in it takes the focus from the field.
	const expanded = focused || shown;

	// The box keeps one line's room in the header. The field and the panel
	// lie over what's below, so the field grows without moving the header.
	return (
		<div
			ref={box}
			onKeyDown={onKeyDown}
			className="relative mx-auto h-[34px] max-w-[780px] min-w-0 flex-[1_1_520px]"
		>
			<div
				{...tourMark("dispatcher")}
				className="absolute top-0 right-0 left-0 z-[110] flex flex-col gap-[6px]"
			>
				<AnswerField
					ref={input}
					value={{ text, refs }}
					label={t("Ask the dispatcher")}
					placeholder={t("Ask anything, or describe a task for any project")}
					agent={null}
					place={ANY_PLACE}
					device={mac}
					files={files}
					projectsOn={mac}
					dropTarget={box}
					hint={expanded ? hint : null}
					look="bar"
					trailing={
						plan && !shown ? (
							<button
								type="button"
								className="my-auto mr-1.5 flex h-[22px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[6px] border border-input bg-secondary px-2 text-[11.5px] font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
								onClick={() => {
									setOpen(true);
									input.current?.focus();
								}}
							>
								<ListChecks
									aria-hidden
									className="size-3 text-prompt-question-text"
									strokeWidth={2.2}
								/>
								{t(PLAN_WAITS)}
							</button>
						) : null
					}
					busy={busy}
					shut={!expanded}
					onChange={(typed) => setDraft(flow, typed.text, typed.refs)}
					onEnter={onEnter}
					onFocus={() => {
						setFocused(true);
						setOpen(true);
					}}
					onBlur={() => setFocused(false)}
				/>
				{shown ? (
					<section
						aria-label={t("Dispatcher")}
						tabIndex={-1}
						{...guard}
						onKeyDown={(e) => {
							// Enter on the panel itself, not on a field or button in it.
							if (e.key === "Enter" && e.target === e.currentTarget && plan) {
								e.preventDefault();
								if (!e.repeat && planRead()) confirmPlan();
							}
						}}
						className="flex max-h-[min(560px,calc(100vh-96px))] flex-col overflow-hidden rounded-xl border border-input bg-card shadow-popup outline-none"
					>
						<div className="flex shrink-0 items-center gap-1 border-b border-sidebar-border py-1.5 pr-2 pl-4">
							<span className="mr-auto truncate text-[12px] text-muted-foreground">
								{dispatcherTitle(account, servers)}
							</span>
							<ChatButtons
								panel={chats}
								device={mac}
								current={talking?.id}
								className={QUIET}
							/>
							<button
								type="button"
								className={QUIET}
								disabled={busy || talking === undefined}
								onClick={newConversation}
							>
								{t("New conversation")}
							</button>
							<button
								type="button"
								className={QUIET}
								disabled={talking === undefined}
								onClick={() => {
									if (!talking) return;
									setOpen(false);
									openAgent(services, talking.id);
								}}
							>
								{t("Open as pane")}
							</button>
						</div>
						{chats.listing && mac ? (
							<ChatsList
								flow={flow}
								device={mac}
								current={talking?.id}
								panel={chats}
							/>
						) : talking ? (
							<>
								<MovedBar flow={flow} device={mac} current={talking.id} />
								<Conversation agent={talking} />
							</>
						) : waiting ? null : (
							<p className="px-4 py-3 text-[12px] text-muted-foreground">
								{noConversationHint(busy)}
							</p>
						)}
						{waiting ? (
							<p
								role="status"
								className="px-4 py-3 text-[12px] text-muted-foreground"
							>
								{t(WAITING_HINT)}
							</p>
						) : null}
						{ran ? (
							<Results
								plan={ran.plan}
								results={ran.results}
								onOpen={() => setOpen(false)}
							/>
						) : plan ? (
							<PlanView
								key={plan.id}
								plan={plan}
								busy={busy}
								keys
								onConfirm={confirmPlan}
								onDismiss={dismissPlan}
							/>
						) : null}
						{note ? (
							<p
								role="alert"
								className="shrink-0 border-t border-sidebar-border px-4 py-2 text-[12px] text-status-error-text"
							>
								{note}
							</p>
						) : null}
					</section>
				) : null}
			</div>
		</div>
	);
};
