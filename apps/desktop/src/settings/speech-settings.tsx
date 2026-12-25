// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Speech to text card: the microphone button, the model it uses, the
// microphone, the key, your own words, and when a recording and the model
// end. It's all this computer's.

import type { SpeechPrefs } from "@maxhq/shared/bindings";
import { formatBytes } from "@maxhq/shared/agent-view/format";
import { LANGUAGES, languageName, t, useI18n } from "@maxhq/shared/i18n";
import { languagesText, partDone } from "@maxhq/shared/speech/wording";
import { useEffect, useState } from "react";
import { useStore } from "zustand";

import { useServices } from "@/app/services";
import { Switch } from "@/components/ui/switch";
import { microphones, removeModel, setSpeechPrefs } from "@/native/speech";
import { Picker } from "@/new-agent/picker";
import { OwnKey } from "@/shortcut-list/sheet";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { speechOf } from "@/speech/store";

import { ConfirmButton, FIELD, Row, SECONDARY, Section } from "./controls";
import type { Note } from "./result";

/** The card's labels, as their keys, for the settings search. */
export const SPEECH_TERMS: readonly string[] = [
	"Speech to text",
	"Microphone button",
	"Speech model",
	"Microphone",
	"Language you speak",
	"Key to dictate",
	"Words to get right",
	"Stop when nobody speaks",
	"Send when I stop",
	"Free the memory",
];

const NONE = "";
const SECONDS = [5, 10, 15, 30, 60];
const MINUTES = [1, 5, 15, 60];

/** Your own words, as you type them: with commas between. */
const Words = ({ words, save }: { words: readonly string[]; save: (words: string[]) => void }) => {
	const [text, setText] = useState(() => words.join(", "));
	const keep = () => {
		const typed = [...new Set(text.split(",").map((word) => word.trim()))].filter(Boolean);
		setText(typed.join(", "));
		if (typed.join() !== words.join()) save(typed);
	};
	return (
		<input
			aria-label={t("Words to get right")}
			value={text}
			placeholder={t("Such as names, with commas between")}
			spellCheck={false}
			onChange={(event) => setText(event.target.value)}
			onBlur={keep}
			onKeyDown={(event) => {
				if (event.key === "Enter" && !event.nativeEvent.isComposing) keep();
			}}
			className={`${FIELD} w-[260px]`}
		/>
	);
};

/** The card. An Intel Mac says why it has no speech to text. */
export const SpeechSettings = () => {
	useI18n();
	const speech = speechOf(useServices());
	const { supported, intel_mac, prefs, model, download } = useStore(
		speech.window,
		({ state }) => state
	);
	const [names, setNames] = useState<readonly string[]>([]);
	const [failed, setFailed] = useState<Note | null>(null);
	useEffect(() => {
		if (!supported) return;
		microphones().then(setNames, (error: unknown) =>
			console.warn("Couldn't list the microphones", error)
		);
	}, [supported]);
	if (intel_mac)
		return (
			<Section title={t("Speech to text")}>
				<Row
					title={t("Needs a Mac with Apple silicon")}
					sub={t(
						"On an Intel Mac, writing a sentence down would take longer than saying it."
					)}
				/>
			</Section>
		);
	if (!supported) return null;

	const fails = (error: unknown) =>
		setFailed({ text: error instanceof Error ? error.message : String(error), error: true });
	const change = (part: Partial<SpeechPrefs>) => {
		setFailed(null);
		setSpeechPrefs({ ...prefs, ...part }).catch(fails);
	};
	const found = model?.found ?? null;
	const languages = found?.languages ?? [];
	const system = t("Follow the system");
	return (
		<Section title={t("Speech to text")}>
			<Row
				title={t("Microphone button")}
				sub={t(
					"In every box you write in. What you say stays on this computer, and no audio is saved."
				)}
				note={failed}
			>
				<Switch
					aria-label={t("Microphone button")}
					checked={prefs.on}
					onCheckedChange={(on) => change({ on })}
				/>
			</Row>
			<Row
				title={t("Speech model")}
				sub={
					download !== null && download.failed === null
						? t("Downloading, {{percent}}%", {
								percent: Math.round(partDone(download) * 100),
							})
						: found !== null
							? [
									found.name,
									languagesText(found.languages),
									formatBytes(found.bytes),
									model?.downloaded
										? t("Downloaded by MaxHQ")
										: t("Your own file, at {{path}}", { path: found.path }),
								]
									.filter(Boolean)
									.join(". ")
							: model !== null
								? t("The model you used isn't at {{path}} any more.", {
										path: model.path,
									})
								: t("None yet. The first press of the microphone asks.")
				}
			>
				{model?.downloaded && (
					<ConfirmButton
						label={t("Remove")}
						question={t("Delete the download?")}
						confirm={t("Delete")}
						onConfirm={() => void removeModel().catch(fails)}
					/>
				)}
				<button
					type="button"
					className={SECONDARY}
					onClick={() => speech.window.setState({ choosing: true })}
				>
					{model === null ? t("Choose…") : t("Change…")}
				</button>
			</Row>
			<Row title={t("Microphone")}>
				<Picker
					label={t("Microphone")}
					valueOnly
					value={prefs.microphone ?? NONE}
					options={[
						{ value: NONE, label: system },
						...names.map((name) => ({ value: name, label: name })),
						// One that isn't connected now stays picked.
						...(prefs.microphone !== null && !names.includes(prefs.microphone)
							? [{ value: prefs.microphone, label: prefs.microphone }]
							: []),
					]}
					onChange={(name) => change({ microphone: name === NONE ? null : name })}
					className="w-[180px]"
				/>
			</Row>
			{languages.length > 1 && (
				<Row
					title={t("Language you speak")}
					sub={t("The model hears it by itself. Pick one if it gets it wrong.")}
				>
					<Picker
						label={t("Language you speak")}
						valueOnly
						value={prefs.language ?? NONE}
						options={[
							{ value: NONE, label: t("Hear it by itself") },
							...LANGUAGES.filter((code) => languages.includes(code)).map((code) => ({
								value: code,
								label: languageName(code),
							})),
						]}
						onChange={(code) => change({ language: code === NONE ? null : code })}
						className="w-[180px]"
					/>
				</Row>
			)}
			<Row
				title={t("Key to dictate")}
				sub={t("Press it to start and again to stop, or hold it while you talk.")}
			>
				<OwnKey
					id="dictate"
					what={t("Key to dictate")}
					hint={keyHint(SHORTCUTS.dictate) || undefined}
				/>
			</Row>
			<Row
				title={t("Words to get right")}
				sub={t(
					"Names it can't know. It already listens for your files, your branch and words developers say."
				)}
			>
				<Words words={prefs.words} save={(words) => change({ words })} />
			</Row>
			<Row
				title={t("Stop when nobody speaks")}
				sub={t("What you said by then waits in the box for you.")}
			>
				<Picker
					label={t("Stop when nobody speaks")}
					valueOnly
					value={prefs.stop_after === null ? NONE : String(prefs.stop_after)}
					options={[
						...SECONDS.map((seconds) => ({
							value: String(seconds),
							label: t("After {{seconds}} seconds", { seconds }),
						})),
						{ value: NONE, label: t("Never") },
					]}
					onChange={(value) =>
						change({ stop_after: value === NONE ? null : Number(value) })
					}
					className="w-[180px]"
				/>
			</Row>
			<Row
				title={t("Send when I stop")}
				sub={t(
					"In the composer and the dispatcher. Off, your words wait in the box for you to read."
				)}
			>
				<Switch
					aria-label={t("Send when I stop")}
					checked={prefs.send}
					onCheckedChange={(send) => change({ send })}
				/>
			</Row>
			<Row
				title={t("Free the memory")}
				sub={t("A model takes about 1 GB while loaded. It loads again in under a second.")}
			>
				<Picker
					label={t("Free the memory")}
					valueOnly
					value={String(prefs.unload_after)}
					options={MINUTES.map((minutes) => ({
						value: String(minutes),
						label:
							minutes === 1
								? t("1 minute after use")
								: t("{{minutes}} minutes after use", { minutes }),
					}))}
					onChange={(value) => change({ unload_after: Number(value) })}
					className="w-[180px]"
				/>
			</Row>
		</Section>
	);
};
