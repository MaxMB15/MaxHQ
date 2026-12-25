// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The question that offers a newer version: which one, a link to what's
// new in it, Later and Update now. Update now shows the download's
// progress here until the app restarts into the new version. Later hides
// it until MaxHQ starts again, and Settings still shows the update. One
// lives with each window.

import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogClose,
	DialogFooter,
	DialogHeader,
} from "@/components/ui/dialog";
import { OutLink } from "@/components/out-link";
import { cn } from "@/lib/utils";
import { useI18n } from "@maxhq/shared/i18n";

import {
	installing,
	later,
	progressOf,
	promptVersion,
	releaseNotesUrl,
	statusText,
	updateNow,
	useUpdates,
} from "./store";

/** The bar that fills as the download comes in, or moves while its size isn't known. */
const ProgressBar = ({ value }: { value: number | null }) => {
	const { t } = useI18n();
	return (
		<div
			role="progressbar"
			aria-label={t("Update progress")}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={value === null ? undefined : Math.round(value * 100)}
			className="h-1.5 overflow-hidden rounded-full bg-track"
		>
			<div
				className={cn(
					"h-full rounded-full bg-primary transition-[width]",
					value === null && "w-1/3 animate-pulse"
				)}
				style={value === null ? undefined : { width: `${value * 100}%` }}
			/>
		</div>
	);
};

/** The update prompt, shown while a newer version waits for an answer. */
export const UpdatePrompt = () => {
	const { t } = useI18n();
	const version = useUpdates(promptVersion);
	const status = useUpdates((s) => s.update?.status);
	const error = useUpdates((s) => s.error);
	const releases = useUpdates((s) => s.update?.release_notes);
	const notes = version === null ? null : releaseNotesUrl(releases, version);
	const busy = installing(status);
	const failed = status?.state === "failed";
	return (
		<Dialog
			alert
			size="sm"
			open={version !== null}
			onOpenChange={(open) => {
				if (!open && version !== null && !busy) later(version);
			}}
		>
			{version !== null && status ? (
				<DialogBody>
					<DialogHeader
						title={t("MaxHQ {{version}} is available", { version })}
						description={
							failed ? (
								<span className="text-status-error-text">{statusText(status)}</span>
							) : busy ? (
								statusText(status)
							) : (
								t("MaxHQ downloads it, puts it in place and restarts.")
							)
						}
					>
						{error && !failed ? (
							<span role="status" className="text-[11.5px] text-status-error-text">
								{error}
							</span>
						) : null}
					</DialogHeader>
					{busy ? <ProgressBar value={progressOf(status)} /> : null}
					<DialogFooter>
						{notes ? (
							<OutLink href={notes} className="mr-auto text-[12.5px]">
								{t("What's new")}
							</OutLink>
						) : null}
						<DialogClose disabled={busy}>{t("Later")}</DialogClose>
						<Button tone="primary" disabled={busy} onClick={() => void updateNow()}>
							{failed ? t("Try again") : t("Update now")}
						</Button>
					</DialogFooter>
				</DialogBody>
			) : null}
		</Dialog>
	);
};
