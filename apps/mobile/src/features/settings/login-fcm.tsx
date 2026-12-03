// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Firebase key the devices sign their pushes to Android phones with, on
// the phone, as the APNs key's page has it. The key goes to devices from a
// computer's app, since only a file its picker offers can be sent and the
// phone has none, so the phone lists the keys devices hold, with Forget.

import { useI18n } from "@maxhq/shared/i18n";

import type { DeviceId } from "@maxhq/shared/bindings";
import { useNow } from "@maxhq/shared/lib/clock";
import { fcmLine } from "@maxhq/shared/settings/login-parts";
import { deviceFirst, heldOf } from "@maxhq/shared/settings/logins";
import { isLive } from "@maxhq/shared/workspaces/state";

import { useView } from "../../services";
import { Card } from "../../ui/Card";
import { CardBody, Muted } from "../devices/section";
import { HeldList, StepsCard } from "./login-parts";
import { tc } from "../macs/wording";

/** The Android pushes page. `device` puts that device's key first. */
export const FcmLogin = ({ device }: { device?: DeviceId }) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const now = useNow(5000);
	return (
		<>
			<StepsCard login="fcm" />
			<Card title={t("Send the Firebase key")} note={t("To each device you tick")}>
				<CardBody first>
					<Muted>
						{tc(
							"Send the key from Settings on your Mac. The phone can't read the key file."
						)}
					</Muted>
				</CardBody>
			</Card>
			<Card
				title={t("Firebase keys devices hold")}
				note={t("Forget deletes the key on the device")}
			>
				<HeldList
					view={view}
					held={deviceFirst(heldOf(view, "fcm"), device)}
					now={now}
					live={(d) => isLive(view, d, now)}
					what={t("the Firebase key")}
					empty={t("No device holds a Firebase key yet.")}
					describe={fcmLine}
				/>
			</Card>
		</>
	);
};
