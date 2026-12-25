// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The dispatcher's own settings in the Dispatcher card in Settings. Act
// directly: on, the dispatcher makes safe changes at once and leaves a card
// with Undo under its answer; off, every change waits in its plan until you
// confirm it. New chat after a pause: how long after a chat's last message
// your next request starts a fresh one. The Mac's `maxd` keeps both with
// the rest of its settings and holds the dispatcher to them.

import { useServices, useView } from "@/app/services";
import { Switch } from "@/components/ui/switch";
import { Picker } from "@/new-agent/picker";
import { Part, Row, StatusNote } from "@/settings/controls";
import type { DeviceId } from "@maxhq/shared/bindings";
import { actsDirectly } from "@maxhq/shared/dispatch/action";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { chatGap, chatGapOptions, DEFAULT_CHAT_GAP_MINUTES } from "@maxhq/shared/settings/chat-gap";
import { useDeviceSave } from "@maxhq/shared/settings/use-device-save";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";

/** What a row says when `device`'s `maxd` doesn't know its setting. */
const tooOld = (view: ViewState, device: DeviceId): string =>
	translate("{{name}}'s maxd is too old for this. Update it first.", {
		name: deviceName(view, device),
	});

/** The Act directly row, with the switch for `device`'s dispatcher. */
export const ActsDirectlyRow = ({ device }: { device: DeviceId }) => {
	useI18n();
	const view = useView((s) => s.view);
	const known = actsDirectly(view, device);
	const { shown, noteFor, save } = useDeviceSave(useServices().source, view, device);
	return (
		<Row
			title={translate("Act directly")}
			sub={
				known === null
					? tooOld(view, device)
					: translate(
							"The dispatcher changes settings, agents and tasks without asking first. It still asks before deleting, stopping a busy agent, granting permissions, turning on a task that waits for approval, or starting an agent in a mode above this device's default that you didn't name."
						)
			}
		>
			<StatusNote note={noteFor("dispatcher_acts")} />
			<Switch
				aria-label={translate("Act directly")}
				checked={known !== null && shown.dispatcher_acts}
				disabled={known === null}
				onCheckedChange={(on) => void save("dispatcher_acts", { dispatcher_acts: on })}
			/>
		</Row>
	);
};

/** The Chats part, with the pause after which `device`'s dispatcher starts a fresh chat. */
export const ChatGapPart = ({ device }: { device: DeviceId }) => {
	useI18n();
	const view = useView((s) => s.view);
	const known = chatGap(view, device);
	const { shown, noteFor, save } = useDeviceSave(useServices().source, view, device);
	const minutes = known === null ? DEFAULT_CHAT_GAP_MINUTES : shown.chat_gap_minutes;
	return (
		<Part title={translate("Chats")} hint={translate("30 minutes by default")}>
			<Row
				title={translate("New chat after a pause")}
				sub={
					known === null
						? tooOld(view, device)
						: translate(
								"When you write again after this long, the dispatcher starts a fresh chat. It still goes back to an earlier chat on the same topic."
							)
				}
			>
				<StatusNote note={noteFor("chat_gap_minutes")} />
				<Picker
					label={translate("New chat after a pause")}
					value={String(minutes)}
					options={chatGapOptions(minutes)}
					onChange={(value) =>
						void save("chat_gap_minutes", { chat_gap_minutes: Number(value) })
					}
					disabled={known === null}
				/>
			</Row>
		</Part>
	);
};
