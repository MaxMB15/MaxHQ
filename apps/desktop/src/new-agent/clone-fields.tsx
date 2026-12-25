// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The fields that clone a repository from its address: the address, with your
// repositories suggested as you type, the device, and the folder it goes in.
// The New agent form and Settings draw them, each with its own buttons.

import { useServices } from "@/app/services";
import { cn } from "@/lib/utils";
import { PathField } from "@/paths/path-field";
import type { WorkspaceId } from "@maxhq/shared/bindings";
import type { CloneForm } from "@maxhq/shared/clone/use-clone-form";
import { t, useI18n } from "@maxhq/shared/i18n";

import { AGENT_FIELD } from "./agent-pickers";
import { Picker } from "./picker";
import { openNewAgent } from "./store";
import { SuggestField } from "./suggest-field";

const HINT = "text-[11.5px] text-muted-foreground";

/** The fields. `onUse` takes the checkout the device has already. */
export const CloneFields = ({
	form,
	onUse,
}: {
	form: CloneForm;
	onUse: (workspace: WorkspaceId) => void;
}) => {
	useI18n();
	const { reads, hadSecret, have } = form;
	return (
		<div role="group" aria-label={t("Clone a repository")} className="flex flex-col gap-3">
			<SuggestField
				label={t("Repository")}
				value={form.typed}
				onChange={form.type}
				suggestions={form.suggestions}
				placeholder={t("https://github.com/owner/name, or owner/name")}
				autoFocus
				disabled={form.busy}
				note={reads ? t("Clones {{address}}", { address: reads }) : null}
			/>
			{hadSecret ? (
				<p className={cn("-mt-1", HINT)}>
					{t(
						"MaxHQ left the sign-in out of the address. The device uses its own to get there."
					)}
				</p>
			) : null}
			{have ? (
				<p className={cn("-mt-1 flex items-baseline gap-2", HINT)}>
					<span className="min-w-0">{have.note}</span>
					<button
						type="button"
						onClick={() => onUse(have.workspace.id)}
						className="shrink-0 text-primary hover:underline"
					>
						{t("Use that one")}
					</button>
				</p>
			) : null}
			{form.devices.length > 1 ? (
				<div>
					<Picker
						label={t("Device")}
						value={form.device ?? ""}
						options={form.devices}
						onChange={form.pickDevice}
						disabled={form.busy}
					/>
				</div>
			) : null}
			<div className="flex flex-col gap-3 min-[560px]:flex-row">
				<div className="flex min-w-0 flex-[2] flex-col gap-1.5">
					<PathField
						device={form.device}
						value={form.parent}
						onChange={form.typeParent}
						label={t("Goes in")}
						title={t("Choose the folder the checkout goes in")}
						placeholder="~/code"
						disabled={form.busy}
						className={cn(AGENT_FIELD, "h-8")}
					/>
				</div>
				<label className="flex min-w-0 flex-1 flex-col gap-1.5">
					<span className="text-[11.5px] font-[550] text-secondary-foreground">
						{t("Folder name")}
					</span>
					<input
						value={form.name}
						onChange={(e) => form.typeName(e.target.value)}
						disabled={form.busy}
						spellCheck={false}
						autoComplete="off"
						className={cn(AGENT_FIELD, "h-8 font-mono text-xs disabled:opacity-60")}
					/>
				</label>
			</div>
			<p className={HINT}>
				{t(
					"Cloning runs nothing from the repository. An agent you start there reads its files and settings, so start one only in code you trust."
				)}
			</p>
		</div>
	);
};

/** Opens the New agent form on a checkout a device has already. */
export const useCheckout = () => {
	const services = useServices();
	return (workspace: WorkspaceId) => {
		const found = services.view.getState().view.tables.workspace.get(workspace);
		openNewAgent(services, found?.project);
	};
};
