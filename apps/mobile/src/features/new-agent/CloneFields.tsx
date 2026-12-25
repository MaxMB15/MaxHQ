// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The fields that clone a repository from its address, as the desktop's: the
// address, with your repositories suggested as you type, the device, and the
// folder it goes in. The New agent form draws the button under them.

import type { WorkspaceId } from "@maxhq/shared/bindings";
import type { CloneForm } from "@maxhq/shared/clone/use-clone-form";
import { useI18n } from "@maxhq/shared/i18n";

import { Button } from "../../ui/Button";
import { Hint, TextField } from "../tasks/fields";
import { Picker } from "../tasks/Picker";
import { SuggestField } from "./SuggestField";

/** The fields. `onUse` takes the checkout the device has already. */
export const CloneFields = ({
	form,
	onUse,
}: {
	form: CloneForm;
	onUse: (workspace: WorkspaceId) => void;
}) => {
	const { t } = useI18n();
	const { reads, hadSecret, have } = form;
	return (
		<>
			<SuggestField
				label={t("Repository")}
				value={form.typed}
				onChange={form.type}
				suggestions={form.suggestions}
				placeholder={t("owner/name, or an address")}
				note={reads ? t("Clones {{address}}", { address: reads }) : null}
				disabled={form.busy}
			/>
			{hadSecret ? (
				<Hint>
					{t(
						"MaxHQ left the sign-in out of the address. The device uses its own to get there."
					)}
				</Hint>
			) : null}
			{have ? (
				<>
					<Hint>{have.note}</Hint>
					<Button
						label={t("Use that one")}
						tone="link"
						onPress={() => onUse(have.workspace.id)}
					/>
				</>
			) : null}
			<Picker
				label={t("Device")}
				value={form.device ?? ""}
				options={form.devices}
				onChange={form.pickDevice}
				disabled={form.busy}
			/>
			<TextField
				label={t("Goes in")}
				value={form.parent}
				onChange={form.typeParent}
				placeholder="~/code"
				disabled={form.busy}
				mono
			/>
			<TextField
				label={t("Folder name")}
				value={form.name}
				onChange={form.typeName}
				disabled={form.busy}
				mono
			/>
			<Hint>
				{t(
					"Cloning runs nothing from the repository. An agent you start there reads its files and settings, so start one only in code you trust."
				)}
			</Hint>
		</>
	);
};
