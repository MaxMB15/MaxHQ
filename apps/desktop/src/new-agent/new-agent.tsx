// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The new-agent form: where it runs, which login and model, the mode it
// starts in, its branch in a container, a git worktree of its own for one in
// a folder, and an optional title and first message. It opens from a project
// in the sidebar, the sidebar's button or Cmd+N, and once `maxd` says the
// agent started, its pane opens. Until you pick where it runs, the form reads
// each candidate's load every 5 seconds and puts the agent on the freest. For
// a repository no device has yet it clones one from its address first, and
// carries on in that. What you leave open starts from the last agent you
// started there, and what you typed waits as a draft when you close the form.
// While this Mac's maxd can't be reached and the agent would run here, it
// offers to start it.

import { Dialog } from "@base-ui/react/dialog";
import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";

import { openAgent } from "@/app/open-agent";
import { useServices, useSteadyView } from "@/app/services";
import type { ProjectId } from "@maxhq/shared/bindings";
import { CloneBanner } from "@/agent-view/clone-banner";
import { worktreeTrustOf } from "@/changes/state";
import { requestConfirm } from "@/components/confirm";
import { isYourKey } from "@/keys/bindings";
import { DEFAULT_SHORTCUTS, keyHint, matches, type Shortcut, SHORTCUTS } from "@/layout/shortcuts";
import { useFieldTyping } from "@/composer/typing-prefs";
import { cn } from "@/lib/utils";
import { PlainBox } from "@/speech/plain-box";
import { LocalMaxdNotice } from "@/main-area/local-maxd";
import { agreedMode } from "@/settings/auto-consent";
import { sendFirstSettingsFor } from "@/settings/project";
import { noticesOf } from "@/sidebar/notices";
import { tourMark } from "@/tour/mark";

import { AGENT_FIELD, AgentPickers } from "./agent-pickers";
import { BranchField } from "./branch-field";
import { CloneFields } from "./clone-fields";
import { WorktreeFields } from "./worktree-fields";
import { canClone } from "@maxhq/shared/clone/clone-form";
import { useCloneForm } from "@maxhq/shared/clone/use-clone-form";
import { inContainer } from "@maxhq/shared/new-agent/spec";
import { useNewAgentForm } from "@maxhq/shared/new-agent/use-form";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";
import {
	closeNewAgent,
	draftsOf,
	lastStarts,
	newAgentOf,
	openNewAgent,
	useNewAgent,
} from "./store";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

const Label = ({ children }: { children: string }) => {
	useI18n();
	return <span className="text-[11.5px] font-[550] text-secondary-foreground">{children}</span>;
};

// Its own key takes Command or Control on every system. One you gave it
// counts only as you made it.
const opensForm = (e: globalThis.KeyboardEvent): boolean => {
	const { newAgent } = SHORTCUTS;
	if (newAgent !== DEFAULT_SHORTCUTS.newAgent) return matches(e, newAgent);
	if (isYourKey(e) || e.shiftKey || e.altKey) return false;
	return e.key.toLowerCase() === "n" && (e.metaKey || e.ctrlKey);
};

/** The key that starts the agent from anywhere in the form. */
const START: Shortcut = { label: "↵", code: "Enter" };

const Form = ({
	project,
	cloneFirst,
	message,
	onStarted,
}: {
	project: ProjectId | null;
	/** Whether it opens on the fields that clone a repository. */
	cloneFirst: boolean;
	/** The First message field, which takes the focus. */
	message: RefObject<HTMLTextAreaElement | null>;
	/** Called before the form closes on an agent that started. */
	onStarted: () => void;
}) => {
	useI18n();
	const services = useServices();
	const view = useSteadyView();
	const {
		now,
		choices,
		resolved: r,
		pick,
		placeNote,
		modeNote,
		efforts,
		effort,
		at,
		folder,
		tree,
		ready,
		busy,
		status,
		failed,
		changed,
		clear,
		start: startAgent,
	} = useNewAgentForm({
		source: services.source,
		view,
		project,
		drafts: draftsOf(services),
		starts: lastStarts,
	});
	const typing = useFieldTyping();
	const [mine] = useState(() => newAgentOf(services).getState().opened);
	const clone = useCloneForm({
		source: services.source,
		view,
		opened: cloneFirst,
		onCloning: ({ id, project }) => pick({ place: "project", project, workspace: id }),
	});

	const start = async () => {
		const agent = await startAgent({
			agree: (mode, device) => agreedMode(services, mode, device),
			before: (spec) => sendFirstSettingsFor(services, spec),
			trustOf: worktreeTrustOf,
			ask: (question) => requestConfirm(services, question),
			missed: (failure) => showFailure(noticesOf(services), failure),
		});
		// Closed meanwhile, you're on to something else, maybe another form.
		const { open, opened } = newAgentOf(services).getState();
		if (agent === null || !open || opened !== mine) return;
		onStarted();
		closeNewAgent(services);
		openAgent(services, agent);
		quoteInbox.focus(agent);
	};

	// Before a picker or a suggestion takes the Enter for itself. A picker's
	// open list is outside the form, though its keys come by here.
	const startOnShortcut = (e: KeyboardEvent<HTMLFormElement>) => {
		if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
		if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
		e.preventDefault();
		e.stopPropagation();
		void go();
	};
	// The form's one way on: the clone while its fields show, else the agent.
	const go = () => (clone.open ? clone.clone() : start());
	const said = clone.open
		? { text: clone.status, failed: clone.failed }
		: { text: status, failed };

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				void go();
			}}
			onKeyDownCapture={startOnShortcut}
			className="flex flex-col gap-4"
		>
			<div className="flex flex-col gap-1">
				<Dialog.Title className="text-[15px] font-[650] text-foreground-strong">
					{translate("New agent")}
				</Dialog.Title>
				<Dialog.Description className="text-[12.5px] text-muted-foreground">
					{translate("MaxHQ starts it and holds it, and its pane opens once it's up.")}
				</Dialog.Description>
			</div>

			<AgentPickers
				view={view}
				choices={choices}
				resolved={r}
				now={now}
				onPick={pick}
				effort={{ options: efforts, value: effort }}
				clone={clone.open || canClone(view) ? clone : undefined}
			>
				{clone.open ? (
					<CloneFields
						form={clone}
						onUse={(workspace) => {
							const { project } = view.tables.workspace.get(workspace) ?? {};
							clone.show(false);
							pick({ place: "project", project: project ?? null, workspace });
						}}
					/>
				) : (
					<>
						{placeNote ? (
							<p className="-mt-2 text-[11.5px] text-muted-foreground">{placeNote}</p>
						) : null}
						{modeNote ? (
							<p className="-mt-2 text-[11.5px] text-muted-foreground">{modeNote}</p>
						) : null}
						{r.workspace ? <CloneBanner workspace={r.workspace.id} /> : null}
						<LocalMaxdNotice device={r.device} onOpen={() => closeNewAgent(services)} />
					</>
				)}
			</AgentPickers>

			{clone.open ? null : (
				<>
					{r.project && r.workspace && inContainer(r.workspace) ? (
						<BranchField
							project={r.project}
							workspace={r.workspace.id}
							value={choices.branch}
							onChange={(branch) => pick({ branch })}
						/>
					) : null}
					{at && tree.kind !== "none" ? (
						<WorktreeFields
							at={at}
							workspace={folder}
							look={tree}
							choices={choices}
							onPick={pick}
						/>
					) : null}

					<label className="flex flex-col gap-1.5">
						<Label>{translate("Title")}</Label>
						<input
							value={choices.title}
							onChange={(e) => pick({ title: e.target.value })}
							placeholder={translate(
								"Optional. Otherwise the CLI or the first message names it"
							)}
							{...typing}
							autoComplete="off"
							className={cn(AGENT_FIELD, "h-8")}
						/>
					</label>
				</>
			)}

			{/* It stays in sight at the bottom while a long form scrolls behind it. */}
			<div
				{...tourMark("start-agent")}
				className="sticky -bottom-5 z-[1] -mx-5 -mt-2 -mb-5 flex flex-col gap-4 bg-card px-5 pt-2 pb-5"
			>
				{clone.open ? null : (
					<label className="flex flex-col gap-1.5">
						<Label>{translate("First message")}</Label>
						<PlainBox>
							<textarea
								ref={message}
								aria-label={translate("First message")}
								value={choices.first}
								onChange={(e) => pick({ first: e.target.value })}
								{...typing}
								placeholder={translate("Optional. What should it work on?")}
								rows={4}
								className={cn(AGENT_FIELD, "resize-none py-2 leading-normal")}
							/>
						</PlainBox>
					</label>
				)}

				<div className="flex items-center gap-2">
					<p
						role="status"
						className={cn(
							"min-w-0 flex-1 text-[11.5px]",
							said.failed ? "text-status-error-text" : "text-muted-foreground"
						)}
					>
						{said.text}
					</p>
					{changed && !clone.open ? (
						<button
							type="button"
							disabled={busy}
							onClick={clear}
							className="inline-flex h-[30px] items-center rounded-[7px] px-2.5 text-[12.5px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
						>
							{translate("Clear")}
						</button>
					) : null}
					<Dialog.Close className="inline-flex h-[30px] items-center rounded-[7px] border border-input bg-secondary px-3 text-[12.5px] text-foreground hover:bg-accent">
						{translate("Cancel")}
					</Dialog.Close>
					<button
						type="submit"
						{...tourMark("start")}
						title={
							clone.open
								? undefined
								: translate("Start agent {{keyHint}}", { keyHint: keyHint(START) })
						}
						disabled={!(clone.open ? clone.ready : ready)}
						className="inline-flex h-[30px] items-center gap-2 rounded-[7px] bg-primary px-3 text-[12.5px] font-[650] text-primary-foreground shadow-lit enabled:hover:brightness-110 disabled:opacity-50"
					>
						{busy || clone.busy
							? translate("Starting")
							: clone.open
								? translate("Clone")
								: translate("Start agent")}
						<span className="text-[10.5px] font-medium opacity-70">
							{keyHint(START)}
						</span>
					</button>
				</div>
			</div>
		</form>
	);
};

/** The form, and the Cmd+N shortcut that opens it. */
export const NewAgent = () => {
	useI18n();
	const services = useServices();
	const open = useNewAgent((s) => s.open);
	const opened = useNewAgent((s) => s.opened);
	const project = useNewAgent((s) => s.project);
	const cloneFirst = useNewAgent((s) => s.clone);
	const message = useRef<HTMLTextAreaElement>(null);
	const started = useRef(false);

	useEffect(() => {
		if (open) started.current = false;
	}, [open]);

	useEffect(() => {
		const onKey = (e: globalThis.KeyboardEvent) => {
			if (!opensForm(e)) return;
			e.preventDefault();
			// Pressing it again with the form open keeps what you typed.
			if (!newAgentOf(services).getState().open) openNewAgent(services);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [services]);

	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) closeNewAgent(services);
			}}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-[120] bg-scrim transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					initialFocus={() => {
						// After what a draft holds. The fields for a clone take it
						// themselves.
						const box = message.current;
						box?.setSelectionRange(box.value.length, box.value.length);
						return box ?? false;
					}}
					// The new agent's composer takes the focus once it started.
					finalFocus={() => !started.current}
					className="fixed top-[12vh] left-1/2 z-[121] max-h-[calc(88vh-16px)] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 overflow-y-auto rounded-xl border border-input bg-card p-5 shadow-popup outline-none"
				>
					<Form
						key={opened}
						project={project}
						cloneFirst={cloneFirst}
						message={message}
						onStarted={() => {
							started.current = true;
						}}
					/>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
};
