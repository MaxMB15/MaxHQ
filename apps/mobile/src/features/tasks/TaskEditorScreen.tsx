// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sheet that makes or edits a scheduled task, as the desktop's: its
// name and prompt, what makes it run, the agent it reaches and the device
// it lives on. A task that repeats at set times shows its time and days on
// the phone's clock, and the hint under them says when it runs in its own
// zone when that's another; a pick goes back to the task's zone. A new webhook's URL shows
// once, after the save, and a signing secret goes to the device on its own
// call, never into the task. Saving needs the Mac's switch for this phone
// on the task's device, so Save stays in view, off, until the Mac turns it
// on. A new URL for a webhook comes from the Mac only. What you typed
// waits when you swipe the sheet away, and Clear starts over.

import { useI18n } from "@maxhq/shared/i18n";

import { type ReactNode, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { type DeviceId, MAX_CHECK_CHARS, type Task, type Weekday } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { dateAtTime, dayOf, timeOfDay } from "@maxhq/shared/lib/zoned-time";
import {
	type DayTime,
	kindPatch,
	localZone,
	onceMoment,
	onClock,
	REPEATS,
	sourceOf,
	takesRequests,
	TIMER_CHOICES,
	toggled,
	TRIGGER_SOURCES,
	type TriggerSource,
	WEEKDAYS,
} from "@maxhq/shared/tasks/draft";
import { checkHint, onceHint, zoneHint } from "@maxhq/shared/tasks/format";
import {
	gitlabHomeNote,
	homeOptions,
	targetOptions,
	targetPatch,
	targetValue,
	taskById,
} from "@maxhq/shared/tasks/place";
import { createUnsavedTasks } from "@maxhq/shared/tasks/unsaved";
import { useTaskEditor } from "@maxhq/shared/tasks/use-editor";
import { deviceName } from "@maxhq/shared/view/select";

import type { ScreenProps } from "../../navigation";
import { useServices, useView } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { confirm } from "../../ui/choose";
import { DateTimeField } from "../../ui/DateTimeField";
import { Header } from "../../ui/Header";
import { KeyboardScreen } from "../../ui/KeyboardScreen";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { Tabs } from "../pulls/Tabs";
import { AgentPickers } from "./AgentPickers";
import { Chips, Hint, Part, TextField, Tick } from "./fields";
import { AddressNote, HookUrl } from "./hook";
import { Picker } from "./Picker";
import {
	GithubFields,
	GitlabFields,
	HoldField,
	PromptFields,
	RulesFields,
	SignatureFields,
} from "./request-fields";
import { onTheComputer, tcOwn } from "../macs/wording";

/** The editors you closed without saving, until the app closes. */
const unsaved = createUnsavedTasks();

const Form = ({
	saved,
	on,
	onDone,
	header,
}: {
	saved: Task | null;
	/** The device it lives on, or the one you made it from. */
	on: DeviceId | null;
	onDone: () => void;
	/** The header with `title`, its back saying Close once there is nothing to cancel. */
	header: (title: string, done?: boolean) => ReactNode;
}) => {
	const { t } = useI18n();

	const { source } = useServices();
	const view = useView((s) => s.view);
	const now = useNow(30_000);
	const {
		draft,
		edit,
		changed,
		clear,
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
		remove,
	} = useTaskEditor({ source, view, saved, on, onDone, unsaved });
	const allowed = useLetsPhone(home);
	const blocked = home !== null && !allowed;

	// An At task's time and days on the phone's clock. Both ways read the
	// clocks at the same moment, so a task you don't touch saves as it was.
	const here = localZone();
	const at = new Date(now);
	const shown = onClock(draft, draft.zone, here, at);
	const setShown = (next: DayTime) => {
		const { time, days } = onClock(next, here, draft.zone, at);
		edit({ time, days });
	};

	if (made && url) {
		return (
			<>
				{header(t("Webhook made"), true)}
				<ScrollView contentContainerStyle={styles.content}>
					<HookUrl url={url} />
					{reach && home ? (
						<AddressNote reach={reach} device={deviceName(view, home)} />
					) : null}
					<Button label={t("Done")} tone="primary" onPress={onDone} />
				</ScrollView>
			</>
		);
	}

	const requests = takesRequests(draft.kind);

	// A task that runs once keeps a moment, which the pickers show here.
	const once = new Date(onceMoment(draft) ?? now);
	const setOnce = (picked: Date) =>
		edit({ onceDay: dayOf(picked, draft.zone), onceTime: timeOfDay(picked, draft.zone) });

	return (
		<>
			{header(saved ? t("Edit task") : t("New scheduled task"))}
			<ScrollView
				contentContainerStyle={styles.content}
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode="interactive"
				automaticallyAdjustKeyboardInsets
			>
				<Hint>
					{tcOwn(
						"Its device sends the prompt to an agent when the task runs, with the Mac closed or not.",
						{
							windows:
								"Its device sends the prompt to an agent when the task runs, whether the PC is on or not.",
							linux: "Its device sends the prompt to an agent when the task runs, whether the computer is on or not.",
						}
					)}
				</Hint>

				<Part label={saved ? t("Edit task") : t("New task")}>
					<TextField
						label={t("Name")}
						value={draft.name}
						onChange={(name) => edit({ name })}
					/>
					<TextField
						label={t("Prompt")}
						value={draft.prompt}
						onChange={(prompt) => edit({ prompt })}
						placeholder={t("What should the agent do each time this runs?")}
						lines={5}
					/>
					{requests ? (
						<Hint>
							{t("Placeholders such as {{value2}} take the request's values.", {
								value2: "{{body.action}}",
							})}
						</Hint>
					) : null}
				</Part>

				<Part title={t("When it runs")}>
					<Picker
						label={t("Runs")}
						value={sourceOf(draft.kind)}
						options={TRIGGER_SOURCES.map((s) => ({ value: s.kind, label: s.label }))}
						onChange={(value) => edit(kindPatch(draft, value as TriggerSource))}
					/>
					{requests ? null : (
						<Tabs
							tabs={TIMER_CHOICES}
							value={draft.kind === "once" ? "once" : "repeat"}
							onChange={(choice) => edit(kindPatch(draft, choice))}
						/>
					)}
					{draft.kind === "once" ? (
						<>
							<View style={styles.moment}>
								<DateTimeField
									label={t("Date")}
									mode="date"
									value={once}
									// A picker shows no day before its first, such as the one it ran on.
									minimumDate={once.getTime() < now ? undefined : new Date(now)}
									onChange={setOnce}
								/>
								<DateTimeField
									label={t("Time")}
									mode="time"
									value={once}
									onChange={setOnce}
								/>
							</View>
							<Hint>{onceHint(draft, now)}</Hint>
						</>
					) : null}
					{draft.kind === "every" || draft.kind === "at" ? (
						<Tabs
							tabs={REPEATS}
							value={draft.kind}
							onChange={(repeat) => edit(kindPatch(draft, repeat))}
						/>
					) : null}
					{draft.kind === "every" ? (
						<TextField
							label={t("Every, minutes")}
							value={draft.minutes}
							onChange={(minutes) => edit({ minutes })}
							keyboardType="number-pad"
						/>
					) : null}
					{draft.kind === "at" ? (
						<>
							<DateTimeField
								label={t("Time")}
								mode="time"
								value={dateAtTime(shown.time, here, at)}
								onChange={(picked) =>
									setShown({ ...shown, time: timeOfDay(picked, here) })
								}
							/>
							<Chips
								label={t("Days")}
								chips={WEEKDAYS.map(({ day, label }) => ({
									key: day,
									label,
									on: shown.days.has(day),
								}))}
								onToggle={(day, on) =>
									setShown({
										...shown,
										days: toggled(shown.days, day as Weekday, on),
									})
								}
							/>
							<Hint>{zoneHint(draft, here)}</Hint>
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
						<Tick
							label={t("Check for work first")}
							note={t(
								"Runs a command on the task's device, and starts the agent only when there's something to do."
							)}
							value={draft.checks}
							onChange={(checks) => edit({ checks })}
						/>
						{draft.checks ? (
							<>
								<TextField
									label={t("Command")}
									value={draft.check}
									onChange={(check) => edit({ check })}
									placeholder='gh pr list --search "review-requested:@me" | grep .'
									mono
									lines={2}
									maxLength={MAX_CHECK_CHARS}
								/>
								<TextField
									label={t("Stop it after, minutes")}
									value={draft.checkMinutes}
									onChange={(checkMinutes) => edit({ checkMinutes })}
									keyboardType="number-pad"
								/>
								<Hint>{checkHint(checkFolder)}</Hint>
							</>
						) : null}
					</Part>
				)}

				{draft.kind === "hook" ? (
					<Part title={t("Webhook")}>
						<Tick
							label={t("Take requests")}
							note={t(
								"Off turns requests away, and closes its Funnel path when it has one."
							)}
							value={listen}
							onChange={setListen}
						/>
						{saved && hook ? (
							<View style={styles.rotate}>
								<View style={styles.grow}>
									<Hint>
										{t(
											"The URL showed once, when it was made. Rotate to get a new one."
										)}
									</Hint>
								</View>
								<Text style={styles.onMac}>{onTheComputer()}</Text>
							</View>
						) : (
							<Hint>{t("The URL shows once, after you save.")}</Hint>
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
					{timerBlocked || warning ? <Hint warn>{timerBlocked ?? warning}</Hint> : null}
					{/* One that's on still shows, so it can go off. */}
					{draft.target === "agent" && (freshBlocked === null || draft.fresh) ? (
						<Tick
							label={t("Start a fresh session each run")}
							note={
								freshBlocked
									? undefined
									: t(
											"Each run starts the agent on a new session in the same place, once its turn is over. The timeline keeps what came before."
										)
							}
							value={draft.fresh}
							onChange={(fresh) => edit({ fresh })}
						/>
					) : null}
					{freshBlocked ? <Hint warn>{freshBlocked}</Hint> : null}
					{draft.target === "new" ? (
						<AgentPickers
							view={view}
							choices={draft.choices}
							resolved={agent}
							now={now}
							onPick={pick}
						/>
					) : null}
					{draft.target === "new" && modeNote ? <Hint>{modeNote}</Hint> : null}
				</Part>

				{note ? (
					<Text
						style={[styles.note, note.error && styles.failed]}
						accessibilityRole={note.error ? "alert" : undefined}
					>
						{note.text}
					</Text>
				) : null}
				<View style={styles.footer}>
					{saved ? (
						<Button
							label={t("Delete")}
							tone="danger"
							disabled={busy}
							onPress={() =>
								confirm(
									{
										title: saved.name,
										detail: t("Its runs and requests go too."),
									},
									t("Delete"),
									() => void remove()
								)
							}
						/>
					) : null}
					<View style={styles.grow}>
						<Button
							label={saved ? t("Save task") : t("Make task")}
							tone="primary"
							disabled={busy || blocked || timerBlocked !== null}
							onPress={() => void save()}
						/>
					</View>
				</View>
				{blocked ? <NeedsSwitch /> : null}
				{changed ? (
					<Button label={t("Clear")} tone="link" disabled={busy} onPress={clear} />
				) : null}
			</ScrollView>
		</>
	);
};

/** The task editor, on a task by its ID, or on a new one. */
export const TaskEditorScreen = ({ navigation, route }: ScreenProps<"TaskEditor">) => {
	const { t } = useI18n();

	const services = useServices();
	const id = route.params?.task;
	// The task as it was when the editor opened, as the desktop's sheet holds it.
	const [found] = useState(() =>
		id === undefined ? undefined : taskById(services.view.getState().view, id)
	);
	const close = () => navigation.goBack();
	const header = (title: string, done?: boolean) => (
		<Header
			title={title}
			sheet
			back={{ label: done ? t("Close") : t("Cancel"), onPress: close, close: true }}
		/>
	);

	return (
		<KeyboardScreen style={styles.screen}>
			{id !== undefined && !found ? (
				<>
					{header(t("Edit task"), true)}
					<Text style={[styles.note, styles.gone]}>{t("This task is gone.")}</Text>
				</>
			) : (
				<Form
					saved={found?.task ?? null}
					on={found?.home ?? route.params?.home ?? null}
					onDone={close}
					header={header}
				/>
			)}
		</KeyboardScreen>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	content: { padding: 14, gap: 14, paddingBottom: 40 },
	moment: { flexDirection: "row", flexWrap: "wrap", gap: 18 },
	rotate: { flexDirection: "row", alignItems: "center", gap: 12 },
	grow: { flex: 1 },
	onMac: { color: color.mutedForeground, fontSize: size.meta, fontWeight: "600" },
	note: { color: color.mutedForeground, fontSize: size.small },
	failed: { color: color.errorText },
	gone: { padding: 16 },
	footer: { flexDirection: "row", alignItems: "center", gap: 10 },
});
