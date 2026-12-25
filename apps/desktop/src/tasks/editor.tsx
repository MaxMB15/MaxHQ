// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sheet that makes or edits a scheduled task: its name and prompt,
// what makes it run, the agent it reaches and the device it lives on. A
// new webhook's URL shows once, after the save, and a signing secret goes
// to the device on its own call, never into the task.

import { useI18n } from "@maxhq/shared/i18n";

import { Dialog } from "@base-ui/react/dialog";

import { Tick } from "@/agent-tools/scope-fields";
import { useServices, useSteadyView } from "@/app/services";
import { commandReturnHint } from "@/changes/keys";
import { Switch } from "@/components/ui/switch";
import { useFieldTyping } from "@/composer/typing-prefs";
import { carefulKeys } from "@/lib/careful-form";
import { cn } from "@/lib/utils";
import { PlainBox } from "@/speech/plain-box";
import { AGENT_FIELD, AgentPickers } from "@/new-agent/agent-pickers";
import { Picker } from "@/new-agent/picker";
import {
	ConfirmButton,
	Label,
	PRIMARY,
	SECONDARY,
	SEG,
	SEG_ITEM,
	StatusNote,
} from "@/settings/controls";
import { tourMark } from "@/tour/mark";
import { type DeviceId, MAX_CHECK_CHARS, type Task } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	kindPatch,
	REPEATS,
	sourceOf,
	takesRequests,
	TIMER_CHOICES,
	toggled,
	TRIGGER_SOURCES,
	type TriggerSource,
	WEEKDAYS,
} from "@maxhq/shared/tasks/draft";
import { checkHint, onceHint } from "@maxhq/shared/tasks/format";
import {
	gitlabHomeNote,
	homeOptions,
	targetOptions,
	targetPatch,
	targetValue,
} from "@maxhq/shared/tasks/place";
import { useTaskEditor } from "@maxhq/shared/tasks/use-editor";
import { deviceName } from "@maxhq/shared/view/select";

import {
	AddressNote,
	GithubFields,
	GitlabFields,
	HoldField,
	HookUrl,
	Part,
	PromptFields,
	RulesFields,
	SignatureFields,
	TextField,
} from "./hook-fields";

/** A row of choices, one of them on. */
const Choice = <T extends string>({
	label,
	choices,
	value,
	onPick,
}: {
	label: string;
	choices: readonly { readonly value: T; readonly label: string }[];
	value: T;
	onPick: (value: T) => void;
}) => (
	<div role="group" aria-label={label} className={SEG}>
		{choices.map((choice) => (
			<button
				key={choice.value}
				type="button"
				aria-pressed={choice.value === value}
				onClick={() => onPick(choice.value)}
				className={SEG_ITEM}
			>
				{choice.label}
			</button>
		))}
	</div>
);

const Form = ({
	saved,
	on,
	onDone,
}: {
	saved: Task | null;
	/** The device it lives on, or the one you made it from. */
	on: DeviceId | null;
	onDone: () => void;
}) => {
	const { t } = useI18n();

	const { source } = useServices();
	const typing = useFieldTyping();
	const view = useSteadyView();
	const now = useNow(30_000);
	const {
		draft,
		edit,
		agent,
		modeNote,
		pick,
		home,
		setHome,
		reach,
		warning,
		timerBlocked,
		checkFolder,
		freshBlocked,
		repos,
		projects,
		gitlabMinutes,
		hook,
		hasSecret,
		kept,
		listen,
		setListen,
		note,
		busy,
		url,
		made,
		save,
		rotate,
		remove,
	} = useTaskEditor({ source, view, saved, on, onDone });

	if (made && url) {
		return (
			<div className="flex flex-col gap-4">
				<Dialog.Title className="text-[15px] font-[650] text-foreground-strong">
					{t("Webhook made")}
				</Dialog.Title>
				<HookUrl url={url} />
				{reach && home ? (
					<AddressNote reach={reach} device={deviceName(view, home)} />
				) : null}
				<div className="flex justify-end">
					<button type="button" className={PRIMARY} onClick={onDone}>
						{t("Done")}
					</button>
				</div>
			</div>
		);
	}

	const requests = takesRequests(draft.kind);

	return (
		<form
			{...tourMark("task-form")}
			aria-label={saved ? t("Edit task") : t("New task")}
			className="flex flex-col gap-4"
			onSubmit={(e) => {
				e.preventDefault();
				void save();
			}}
			// It can put a webhook on the internet.
			onKeyDown={carefulKeys}
		>
			<div className="flex flex-col gap-1">
				<Dialog.Title className="text-[15px] font-[650] text-foreground-strong">
					{saved ? t("Edit task") : t("New scheduled task")}
				</Dialog.Title>
				<Dialog.Description className="text-[12.5px] text-muted-foreground">
					{t(
						"Its device sends the prompt to an agent when the task runs, with the Mac closed or not."
					)}
				</Dialog.Description>
			</div>

			<TextField label={t("Name")} value={draft.name} onChange={(name) => edit({ name })} />
			<label className="flex flex-col gap-1.5">
				<Label>{t("Prompt")}</Label>
				<PlainBox>
					<textarea
						aria-label={t("Prompt")}
						{...typing}
						value={draft.prompt}
						onChange={(e) => edit({ prompt: e.target.value })}
						placeholder={t("What should the agent do each time this runs?")}
						rows={4}
						className={cn(AGENT_FIELD, "resize-none py-2 leading-normal")}
					/>
				</PlainBox>
				{requests ? (
					<span className="text-[11.5px] text-muted-foreground">
						{t("Placeholders such as {{value2}} take the request's values.", {
							value2: "{{body.action}}",
						})}
					</span>
				) : null}
			</label>

			<Part title={t("When it runs")}>
				<Picker
					label={t("Runs", { context: "schedule" })}
					value={sourceOf(draft.kind)}
					options={TRIGGER_SOURCES.map((s) => ({ value: s.kind, label: s.label }))}
					onChange={(value) => edit(kindPatch(draft, value as TriggerSource))}
				/>
				{requests ? null : (
					<div className="flex flex-wrap gap-2">
						<Choice
							label={t("How often")}
							choices={TIMER_CHOICES}
							value={draft.kind === "once" ? "once" : "repeat"}
							onPick={(choice) => edit(kindPatch(draft, choice))}
						/>
						{draft.kind === "every" || draft.kind === "at" ? (
							<Choice
								label={t("Repeats")}
								choices={REPEATS}
								value={draft.kind}
								onPick={(repeat) => edit(kindPatch(draft, repeat))}
							/>
						) : null}
					</div>
				)}
				{draft.kind === "once" ? (
					<>
						<div className="flex flex-wrap items-end gap-3">
							<TextField
								label={t("Date")}
								type="date"
								value={draft.onceDay}
								onChange={(onceDay) => edit({ onceDay })}
								className="w-[150px]"
							/>
							<TextField
								label={t("Time")}
								type="time"
								value={draft.onceTime}
								onChange={(onceTime) => edit({ onceTime })}
								className="w-[120px]"
							/>
						</div>
						<span className="selectable text-[11.5px] text-muted-foreground">
							{onceHint(draft, now)}
						</span>
					</>
				) : null}
				{draft.kind === "every" ? (
					<TextField
						label={t("Every, minutes")}
						value={draft.minutes}
						onChange={(minutes) => edit({ minutes })}
						className="w-[160px]"
					/>
				) : null}
				{draft.kind === "at" ? (
					<>
						<div className="flex flex-wrap items-end gap-3">
							<TextField
								label={t("Time")}
								type="time"
								value={draft.time}
								onChange={(time) => edit({ time })}
								className="w-[120px]"
							/>
							<div role="group" aria-label={t("Days")} className="flex gap-1">
								{WEEKDAYS.map(({ day, label }) => {
									const on = draft.days.has(day);
									return (
										<button
											key={day}
											type="button"
											aria-pressed={on}
											onClick={() =>
												edit({ days: toggled(draft.days, day, !on) })
											}
											className={cn(
												"h-8 w-[42px] rounded-[7px] border text-[12px]",
												on
													? "border-primary bg-primary/15 text-foreground"
													: "border-input bg-secondary text-muted-foreground hover:bg-accent"
											)}
										>
											{label}
										</button>
									);
								})}
							</div>
						</div>
						<span className="selectable text-[11.5px] text-muted-foreground">
							{t("In {{zone}}. No days picked runs it every day.", {
								zone: draft.zone,
							})}
						</span>
					</>
				) : null}
				{draft.kind === "github_events" ? (
					<GithubFields draft={draft} edit={edit} repos={repos} />
				) : null}
				{draft.kind === "gitlab_events" ? (
					<GitlabFields
						draft={draft}
						edit={edit}
						projects={projects}
						note={gitlabHomeNote(view, home, draft.project, gitlabMinutes)}
						minutes={gitlabMinutes}
					/>
				) : null}
			</Part>

			{requests ? null : (
				<Part title={t("Before it runs")}>
					<div className="flex flex-col gap-1">
						<Tick
							label={t("Check for work first")}
							checked={draft.checks}
							onChange={(checks) => edit({ checks })}
						/>
						<span className="text-[11.5px] text-muted-foreground">
							{t(
								"Runs a command on the task's device, and starts the agent only when there's something to do."
							)}
						</span>
					</div>
					{draft.checks ? (
						<>
							<label className="flex flex-col gap-1.5">
								<Label>{t("Command")}</Label>
								<textarea
									aria-label={t("Command")}
									value={draft.check}
									onChange={(e) => edit({ check: e.target.value })}
									placeholder='gh pr list --search "review-requested:@me" | grep .'
									rows={2}
									maxLength={MAX_CHECK_CHARS}
									spellCheck={false}
									autoCapitalize="off"
									autoCorrect="off"
									className={cn(
										AGENT_FIELD,
										"resize-none py-2 font-mono text-xs leading-normal"
									)}
								/>
							</label>
							<TextField
								label={t("Stop it after, minutes")}
								value={draft.checkMinutes}
								onChange={(checkMinutes) => edit({ checkMinutes })}
								className="w-[160px]"
							/>
							<span className="selectable text-[11.5px] text-muted-foreground">
								{checkHint(checkFolder)}
							</span>
						</>
					) : null}
				</Part>
			)}

			{draft.kind === "hook" ? (
				<Part title={t("Webhook")}>
					<div className="flex items-center justify-between gap-3">
						<span className="flex flex-col gap-0.5">
							<span className="text-[12.5px] text-foreground">
								{t("Take requests")}
							</span>
							<span className="text-[11.5px] text-muted-foreground">
								{t(
									"Off turns requests away, and closes its Funnel path when it has one."
								)}
							</span>
						</span>
						<Switch
							aria-label={t("Take requests")}
							checked={listen}
							onCheckedChange={setListen}
						/>
					</div>
					{url ? <HookUrl url={url} /> : null}
					{saved && hook ? (
						<div className="flex items-center justify-between gap-3">
							<span className="text-[11.5px] text-muted-foreground">
								{t(
									"The URL showed once, when it was made. Rotate to get a new one."
								)}
							</span>
							<ConfirmButton
								label={t("Rotate URL")}
								question={t("The current URL stops working.")}
								confirm={t("Rotate")}
								onConfirm={() => void rotate()}
							/>
						</div>
					) : (
						<span className="text-[11.5px] text-muted-foreground">
							{t("The URL shows once, after you save.")}
						</span>
					)}
					{reach && home ? (
						<AddressNote reach={reach} device={deviceName(view, home)} />
					) : null}
					<SignatureFields draft={draft} edit={edit} hasSecret={hasSecret} />
					<HoldField draft={draft} edit={edit} />
				</Part>
			) : null}

			{requests ? (
				<Part title={t("Fields in the prompt")}>
					<PromptFields draft={draft} edit={edit} />
				</Part>
			) : null}

			{requests ? (
				<Part title={t("Requests it takes")}>
					<RulesFields draft={draft} edit={edit} />
				</Part>
			) : null}

			<Part title={t("Where it goes")}>
				<div className="flex flex-wrap gap-2">
					<Picker
						label={t("Sends to")}
						value={targetValue(draft)}
						options={targetOptions(view, kept)}
						onChange={(value) => edit(targetPatch(value))}
					/>
					<Picker
						label={t("Lives on")}
						value={home ?? ""}
						options={homeOptions(view)}
						onChange={setHome}
						disabled={saved !== null}
					/>
				</div>
				{timerBlocked || warning ? (
					<span className="selectable text-[11.5px] text-status-busy-text">
						{timerBlocked ?? warning}
					</span>
				) : null}
				{draft.target === "agent" ? (
					<div className="flex flex-col gap-1">
						<Tick
							label={t("Start a fresh session each run")}
							checked={draft.fresh}
							onChange={(fresh) => edit({ fresh })}
							// One that's on can still go off.
							disabled={freshBlocked !== null && !draft.fresh}
						/>
						<span
							className={cn(
								"selectable text-[11.5px]",
								freshBlocked ? "text-status-busy-text" : "text-muted-foreground"
							)}
						>
							{freshBlocked ??
								t(
									"Each run starts the agent on a new session in the same place, once its turn is over. The timeline keeps what came before."
								)}
						</span>
					</div>
				) : null}
				{draft.target === "new" ? (
					<AgentPickers
						view={view}
						choices={draft.choices}
						resolved={agent}
						now={now}
						onPick={pick}
					>
						{modeNote ? (
							<p className="text-[11.5px] text-muted-foreground">{modeNote}</p>
						) : null}
					</AgentPickers>
				) : null}
			</Part>

			{/* The buttons stay in sight while the form scrolls behind them. */}
			<div className="sticky -bottom-5 z-[1] -mx-5 -mt-2 -mb-5 flex items-center justify-end gap-2.5 bg-card px-5 pt-2 pb-5">
				{saved ? (
					<ConfirmButton
						label={t("Delete")}
						question={t("Its runs and requests go too.")}
						confirm={t("Delete")}
						onConfirm={() => void remove()}
						disabled={busy}
					/>
				) : null}
				<StatusNote note={note} className="min-w-0 flex-1 text-right" />
				<Dialog.Close className={SECONDARY} disabled={busy}>
					{t("Cancel")}
				</Dialog.Close>
				<button
					type="submit"
					className={PRIMARY}
					title={commandReturnHint()}
					disabled={busy || timerBlocked !== null}
				>
					{saved ? t("Save task") : t("Make task")}
				</button>
			</div>
		</form>
	);
};

/** What the editor is open on: a saved task and its home, or a new task and the device you made it from. */
export type Editing = { readonly task: Task | null; readonly home: DeviceId | null };

/** The editor sheet, open while `editing` isn't null. */
export const TaskEditor = ({
	editing,
	onClose,
}: {
	editing: Editing | null;
	onClose: () => void;
}) => {
	useI18n();
	return (
		<Dialog.Root
			open={editing !== null}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-[120] bg-scrim transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup className="fixed top-1/2 left-1/2 z-[121] max-h-[calc(100vh-64px)] w-[min(600px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-input bg-card p-5 shadow-popup outline-none">
					{editing ? (
						<Form
							key={editing.task?.id ?? "new"}
							saved={editing.task}
							on={editing.home}
							onDone={onClose}
						/>
					) : null}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
};
