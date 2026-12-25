// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The small dialog that renames an agent: its name in a box, selected so
// typing replaces it, with Cancel and Save under it. A blank name brings
// the agent's own title back, and a banner says why maxd refused.

import { useI18n } from "@maxhq/shared/i18n";

import { type ComponentRef, useRef } from "react";
import { useStore } from "zustand";

import { Button } from "../../ui/Button";
import { Input } from "../../ui/Field";
import { FormButtons, FormDialog } from "../../ui/FormDialog";
import { notifyError } from "../../ui/notice";
import type { RenameDialog as Dialog } from "./more";

export const RenameDialog = ({ dialog }: { dialog: Dialog }) => {
	const { t } = useI18n();

	const open = useStore(dialog.store, (s) => s.agent !== null);
	const draft = useStore(dialog.store, (s) => s.draft);
	const input = useRef<ComponentRef<typeof Input>>(null);
	const save = () =>
		void dialog.save().then((why) => {
			if (why !== null) notifyError(why);
		});

	return (
		<FormDialog
			open={open}
			title={t("Rename agent")}
			onShow={() => input.current?.focus()}
			onClose={dialog.cancel}
		>
			<Input
				ref={input}
				value={draft}
				onChangeText={dialog.edit}
				accessibilityLabel={t("Agent name")}
				selectTextOnFocus
				autoCorrect={false}
				returnKeyType="done"
				onSubmitEditing={save}
			/>
			<FormButtons>
				<Button label={t("Cancel")} grow={1} onPress={dialog.cancel} />
				<Button label={t("Save")} tone="primary" grow={1} onPress={save} />
			</FormButtons>
		</FormDialog>
	);
};
