// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The dialog the first press of a microphone opens: what speech to text
// does, that it stays on this computer, and which model to use. It looks
// for models on this computer only while it's open, and puts the ones it
// finds first. A download goes on after it closes.

import type { SpeechChoices, SpeechDownload } from "@maxhq/shared/bindings";
import { formatBytes } from "@maxhq/shared/agent-view/format";
import { t, useI18n } from "@maxhq/shared/i18n";
import { type SpeechChoice, speechChoicesFor } from "@maxhq/shared/speech/choices";
import { languagesText, partDone } from "@maxhq/shared/speech/wording";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useStore } from "zustand";

import { useServices } from "@/app/services";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogClose,
	DialogFooter,
	DialogHeader,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
	downloadModel,
	openMicrophoneSettings,
	pauseDownload,
	pickModel,
	speechChoices,
	takeFoundModel,
} from "@/native/speech";

import { speechOf } from "./store";

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** What a choice is called, and what picking it means. */
const wordsFor = (choice: SpeechChoice): { name: string; detail: string; tag?: string } => {
	switch (choice.kind) {
		case "found": {
			const { model } = choice;
			const size = formatBytes(model.bytes);
			const where = t("{{place}}, {{size}}. It stays where it is.", {
				place: model.place,
				size,
			});
			const knows = languagesText(model.languages);
			return {
				name: model.name,
				detail: knows === null ? where : `${knows}. ${where}`,
				tag: t("On this computer"),
			};
		}
		case "offer": {
			const { offer } = choice;
			return {
				name: offer.name,
				detail: [
					languagesText(offer.languages),
					t("By {{maker}}, a download of {{size}}", {
						maker: offer.maker,
						size: formatBytes(offer.bytes),
					}),
				]
					.filter(Boolean)
					.join(". "),
			};
		}
		case "file":
			return {
				name: t("Another model file…"),
				detail: t("A speech model you have as a GGUF file"),
			};
	}
};

const Choice = ({
	choice,
	picked,
	onPick,
}: {
	choice: SpeechChoice;
	picked: boolean;
	onPick: () => void;
}) => {
	const { name, detail, tag } = wordsFor(choice);
	return (
		<label
			className={cn(
				"flex cursor-pointer items-start gap-3 rounded-[9px] border px-3 py-2.5",
				picked ? "border-selected-ring bg-selected" : "border-border hover:bg-accent"
			)}
		>
			<input
				type="radio"
				name="speech-model"
				checked={picked}
				onChange={onPick}
				className="mt-[3px] accent-primary"
			/>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="flex flex-wrap items-center gap-x-2 text-[12.5px] font-[600] text-foreground">
					{name}
					{tag !== undefined && (
						<span className="rounded-[5px] bg-status-ready/15 px-1.5 text-[11px] font-[500] text-status-ready-text">
							{tag}
						</span>
					)}
				</span>
				<span className="text-xs text-muted-foreground">
					{detail}
					{choice.kind === "offer" && (
						<>
							{". "}
							<a
								href={choice.offer.license_url}
								target="_blank"
								rel="noreferrer"
								className="text-primary underline-offset-2 hover:underline"
							>
								{choice.offer.license}
							</a>
						</>
					)}
				</span>
			</span>
		</label>
	);
};

const Downloading = ({ download }: { download: SpeechDownload }) => (
	<div className="flex flex-col gap-1.5">
		<div
			role="progressbar"
			aria-label={t("Downloading the speech model")}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={Math.round(partDone(download) * 100)}
			className="h-[5px] overflow-hidden rounded-full bg-track"
		>
			<div
				className="h-full bg-primary"
				style={{ width: `${(partDone(download) * 100).toFixed(1)}%` }}
			/>
		</div>
		<span className="text-xs text-muted-foreground tabular-nums">
			{t("{{done}} of {{total}}. You can close this, and it goes on.", {
				done: formatBytes(download.done),
				total: formatBytes(download.total),
			})}
		</span>
	</div>
);

/** What the dialog holds while it's open. */
const Models = ({ close }: { close: () => void }) => {
	const { language } = useI18n();
	const speech = speechOf(useServices());
	const download = useStore(speech.window, ({ state }) => state.download);
	const missing = useStore(speech.window, ({ state }) =>
		state.model !== null && state.model.found === null ? state.model.path : null
	);
	const [choices, setChoices] = useState<SpeechChoices | null>(null);
	const [picked, setPicked] = useState<string | null>(null);
	const [working, setWorking] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let open = true;
		speechChoices().then(
			(found) => {
				if (open) setChoices(found);
			},
			(reason: unknown) => {
				if (!open) return;
				// It can still download one, or take a file.
				setChoices({ found: [], offers: [] });
				setError(messageOf(reason));
			}
		);
		return () => {
			open = false;
		};
	}, []);

	const offered = choices === null ? null : speechChoicesFor(choices, language);
	const chosen = offered?.find(({ id }) => id === picked) ?? offered?.[0];
	const running = download !== null && download.failed === null;

	const use = async () => {
		if (!chosen) return;
		setError(null);
		setWorking(true);
		try {
			if (chosen.kind === "found") await takeFoundModel(chosen.model.path);
			else if (chosen.kind === "offer") await downloadModel(chosen.offer.id);
			else if (!(await pickModel(t("Pick a speech model")))) return;
			// A paused download ends without a model, so the dialog stays.
			if (speech.window.getState().state.model?.found) close();
		} catch (reason) {
			setError(messageOf(reason));
		} finally {
			setWorking(false);
		}
	};

	return (
		<DialogBody>
			<DialogHeader
				title={t("Talk instead of typing")}
				description={t(
					"Press the microphone in any box, speak, and your words go in at the cursor. It all runs on this computer. Nothing you say is saved or sent anywhere."
				)}
			/>
			{missing !== null && (
				<p className="selectable text-xs text-status-error-text">
					{t("The model you used isn't at {{path}} any more.", { path: missing })}
				</p>
			)}
			{offered === null ? (
				<p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
					<LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" />
					{t("Looking for speech models on this computer")}
				</p>
			) : (
				<fieldset disabled={working || running} className="flex flex-col gap-2">
					<legend className="sr-only">{t("Speech model")}</legend>
					{offered.map((choice) => (
						<Choice
							key={choice.id}
							choice={choice}
							picked={choice.id === chosen?.id}
							onPick={() => setPicked(choice.id)}
						/>
					))}
				</fieldset>
			)}
			{running ? (
				<Downloading download={download} />
			) : working ? (
				<p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
					<LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" />
					{t("Getting ready. The first time takes a few seconds.")}
				</p>
			) : null}
			{(error ?? download?.failed) && (
				<p role="alert" className="selectable text-xs text-status-error-text">
					{error ?? download?.failed}
				</p>
			)}
			<DialogFooter>
				{running ? (
					<>
						<Button tone="ghost" onClick={() => void pauseDownload()}>
							{t("Pause")}
						</Button>
						<DialogClose>{t("Close")}</DialogClose>
					</>
				) : (
					<>
						<DialogClose tone="ghost">{t("Not now")}</DialogClose>
						<Button
							tone="primary"
							disabled={working || chosen === undefined}
							onClick={() => void use()}
						>
							{chosen?.kind === "offer"
								? t("Download")
								: chosen?.kind === "file"
									? t("Choose a file…")
									: t("Use this model")}
						</Button>
					</>
				)}
			</DialogFooter>
		</DialogBody>
	);
};

/** The dialog that picks a speech model, wherever in the window it was asked for. */
export const SpeechModelDialog = () => {
	const { window } = speechOf(useServices());
	const open = useStore(window, ({ choosing }) => choosing);
	const close = () => window.setState({ choosing: false });
	return (
		<Dialog open={open} onOpenChange={(next) => !next && close()}>
			{open && <Models close={close} />}
		</Dialog>
	);
};

/** The dialog that says the system keeps the microphone from MaxHQ. */
export const NoMicrophoneDialog = () => {
	useI18n();
	const { window } = speechOf(useServices());
	const open = useStore(window, ({ refused }) => refused);
	const [error, setError] = useState<string | null>(null);
	const close = () => window.setState({ refused: false });
	return (
		<Dialog open={open} onOpenChange={(next) => !next && close()} size="sm">
			<DialogBody>
				<DialogHeader
					title={t("MaxHQ can't use the microphone")}
					description={t(
						"macOS keeps it off until you allow MaxHQ in System Settings, under Privacy & Security, Microphone."
					)}
				/>
				{error !== null && (
					<p role="alert" className="text-xs text-status-error-text">
						{error}
					</p>
				)}
				<DialogFooter>
					<DialogClose tone="ghost">{t("Not now")}</DialogClose>
					<Button
						tone="primary"
						onClick={() => {
							openMicrophoneSettings().then(close, (reason: unknown) =>
								setError(messageOf(reason))
							);
						}}
					>
						{t("Open System Settings")}
					</Button>
				</DialogFooter>
			</DialogBody>
		</Dialog>
	);
};
