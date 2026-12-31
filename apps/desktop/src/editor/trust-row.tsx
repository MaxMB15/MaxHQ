// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useState } from "react";
import { useStore } from "zustand";

import { useServices } from "@/app/services";
import { ConsentCard } from "@/components/consent-card";
import { LineList } from "@/components/line-list";
import type { FilesAt } from "@maxhq/shared/bindings";
import type { EditorSession } from "@maxhq/shared/editor/session";
import { useI18n } from "@maxhq/shared/i18n";
import { deviceName } from "@maxhq/shared/view/select";

import { agree, deviceAt } from "./sessions";

/** Git's question about a repository's own settings, before it reads marks. */
export const TrustRow = ({ at, session }: { at: FilesAt; session: EditorSession }) => {
	const { t } = useI18n();
	const services = useServices();
	const trust = useStore(session.explorer.store, (state) => state.trust);
	const [open, setOpen] = useState(false);
	if (!trust) return null;
	const { view } = services.view.getState();
	const device = deviceAt(view, at);
	if (!open)
		return (
			<button
				type="button"
				onClick={() => setOpen(true)}
				className="mx-2 mb-1 rounded-[5px] border border-border px-2 py-1 text-left text-[11.5px] text-muted-foreground hover:bg-accent hover:text-foreground"
			>
				{t("Git needs your yes to mark changed files")}
			</button>
		);
	return (
		<div className="max-h-[60%] shrink-0 overflow-y-auto px-2 pb-2">
			<ConsentCard
				title={t("Marking changed files can run programs")}
				risk={t(
					"This repository's own git settings name programs or places that git uses to show changes. They would run on {{device}} as you, outside the agent's sandbox, and an agent can write these settings. Go on only if you know them.",
					{ device: device ? deviceName(view, device) : t("this device") }
				)}
				details={[]}
				answers={[
					{
						label: t("Mark changed files"),
						onAnswer: () => agree(services, at, trust.token),
					},
				]}
				remember={t("Asks again when one of these settings changes.")}
			>
				<LineList label={t("Git settings")} items={trust.settings} />
			</ConsentCard>
		</div>
	);
};
