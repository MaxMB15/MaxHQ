// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The devflow pack row of a project's Skills tab: the library source its
// checkouts install whole, or none, and where each checkout's copy
// stands, with a failed install's last log lines and a retry. Taking the
// pack out asks first, and names the files left for you to delete.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogClose,
	DialogFooter,
	DialogHeader,
} from "@/components/ui/dialog";
import { ClippedValue } from "@/components/copy-field";
import { cn } from "@/lib/utils";
import { FIELD } from "@/settings/controls";
import type { CheckoutSkills, SkillLibrary, SkillLock } from "@maxhq/shared/bindings";
import {
	PACK_LEFT_FILES,
	packHasUpdate,
	packSources,
	packStateText,
	withPack,
} from "@maxhq/shared/skills/pack";

/** Asks before the pack comes out of the checkouts. */
const RemoveDialog = ({
	open,
	onOpenChange,
	onRemove,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onRemove: () => void;
}) => {
	const { t } = useI18n();
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogBody>
				<DialogHeader
					title={t("Remove the devflow pack")}
					description={t(
						"This takes the pack, its links and its exclude lines out of each checkout. These stay, since you may have changed them. Delete them by hand if you don't want them:"
					)}
				/>
				<ul
					aria-label={t("Left for you to delete")}
					className="flex flex-col gap-0.5 rounded-[7px] border border-border bg-subpanel px-2.5 py-2"
				>
					{PACK_LEFT_FILES.map((path) => (
						<li
							key={path}
							className="selectable font-mono text-[11.5px] text-foreground"
						>
							{path}
						</li>
					))}
				</ul>
				<DialogFooter>
					<DialogClose>{t("Cancel")}</DialogClose>
					<Button tone="danger" onClick={onRemove}>
						{t("Remove")}
					</Button>
				</DialogFooter>
			</DialogBody>
		</Dialog>
	);
};

export const PackRow = ({
	library,
	lock,
	checkouts,
	busy,
	onSave,
	onRetry,
}: {
	library: SkillLibrary;
	lock: SkillLock;
	checkouts: readonly CheckoutSkills[];
	busy: boolean;
	onSave: (next: SkillLock, doing: string, done: string) => void;
	onRetry: () => void;
}) => {
	const { t } = useI18n();

	const [removing, setRemoving] = useState(false);
	const sources = packSources(library);
	const shown = checkouts.filter((checkout) => checkout.pack);
	if (sources.length === 0 && !lock.pack && shown.length === 0) return null;
	return (
		<div className="flex flex-col gap-2 border-t border-sidebar-border px-3 py-3">
			<div className="flex items-center gap-2">
				<span className="mr-auto text-xs text-secondary-foreground">
					{t("Devflow pack")}
				</span>
				{packHasUpdate(library, lock) ? (
					<Button
						size="md"
						aria-label={t("Update the pack")}
						disabled={busy}
						onClick={() =>
							onSave(
								withPack(library, lock, lock.pack!.source),
								t("Updating"),
								t("Updated")
							)
						}
					>
						{t("Update")}
					</Button>
				) : null}
				<select
					aria-label={t("Devflow pack")}
					className={cn(FIELD, "w-auto")}
					value={lock.pack?.source ?? ""}
					disabled={busy}
					onChange={(e) => {
						if (!e.target.value && lock.pack) setRemoving(true);
						else
							onSave(
								withPack(library, lock, e.target.value || null),
								t("Saving"),
								t("Saved")
							);
					}}
				>
					<option value="">{t("None")}</option>
					{sources.map((source) => (
						<option key={source.id} value={source.id}>
							{source.name}
						</option>
					))}
				</select>
			</div>
			{shown.length > 0 ? (
				<ul aria-label={t("Pack in the checkouts")} className="flex flex-col gap-1.5">
					{shown.map((checkout) => (
						<li key={checkout.path} className="flex flex-col gap-1">
							<ClippedValue
								value={checkout.path}
								label={t("Copy path")}
								className="font-mono text-[11px] text-muted-foreground"
							/>
							<span
								className={cn(
									"selectable text-xs",
									checkout.pack?.state === "failed"
										? "text-status-busy-text"
										: "text-secondary-foreground"
								)}
							>
								{packStateText(checkout)}
							</span>
							{checkout.pack?.state === "failed" ? (
								<>
									<pre className="selectable max-h-32 overflow-auto rounded bg-muted px-2 py-1 font-mono text-[11px] whitespace-pre-wrap text-muted-foreground">
										{checkout.pack.lines.join("\n")}
									</pre>
									<Button
										size="md"
										className="self-start"
										aria-label={t("Retry the pack in {{path}}", {
											path: checkout.path,
										})}
										disabled={busy}
										onClick={onRetry}
									>
										{t("Retry")}
									</Button>
								</>
							) : null}
						</li>
					))}
				</ul>
			) : null}
			<RemoveDialog
				open={removing}
				onOpenChange={setRemoving}
				onRemove={() => {
					setRemoving(false);
					onSave(withPack(library, lock, null), t("Removing"), t("Removed"));
				}}
			/>
		</div>
	);
};
