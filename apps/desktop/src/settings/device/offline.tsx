// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a device's tab says over its cards while the device doesn't answer:
// since when, that these are the settings it last had, and a way to try
// again or see what's wrong.

import { useServices } from "@/app/services";

import type { DeviceId, Timestamp } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { useAction } from "@maxhq/shared/lib/use-action";
import { formatWhen } from "@maxhq/shared/status/format";
import type { ViewState } from "@maxhq/shared/view/replica";
import { linkForDevice } from "@maxhq/shared/view/select";

import { SECONDARY, StatusNote } from "../controls";
import { closeSettings } from "../store";

export const OfflineNote = ({
	device,
	name,
	view,
	now,
}: {
	device: DeviceId;
	name: string;
	view: ViewState;
	now: Timestamp;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const { busy, note, run } = useAction();
	const link = linkForDevice(view, device);
	const state = link?.state;
	const seen = state?.state === "unreachable" ? state.last_seen : null;
	return (
		<div
			role="status"
			className="flex items-center gap-3 rounded-[11px] border border-status-connecting/40 bg-status-connecting/10 px-4 py-3"
		>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="text-[12.5px] font-[600] text-foreground">
					{seen === null
						? t("{{name}} isn't connected", { name })
						: t("{{name}} last answered {{when}}", {
								name,
								when: formatWhen(seen, now),
							})}
				</span>
				<span className="text-xs text-secondary-foreground">
					{t("These are its last settings. You can change them once it's back.")}
				</span>
				<StatusNote note={note} />
			</div>
			{link ? (
				<>
					<button
						type="button"
						className={SECONDARY}
						onClick={() => {
							const ui = services.ui.getState();
							ui.setMode("devices");
							ui.selectLink(link.id);
							closeSettings(services);
						}}
					>
						{t("Show device")}
					</button>
					<button
						type="button"
						className={SECONDARY}
						disabled={busy}
						onClick={() =>
							void run(t("Trying"), () => services.source.refreshLinks(link.id))
						}
					>
						{t("Try now")}
					</button>
				</>
			) : null}
		</div>
	);
};
