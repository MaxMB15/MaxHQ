// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The keys devices push to phones with, Apple's and Firebase's, under the
// phones. Each is set up once, so it stays folded, unless a phone waits for
// the one it needs and no device holds it.

import { type ReactNode, useState } from "react";

import { useViewOf } from "@/app/services";
import type { PushService } from "@maxhq/shared/bindings";
import { formatList, t as translate, useI18n } from "@maxhq/shared/i18n";
import { FCM_STEPS } from "@maxhq/shared/settings/login-steps";
import { heldOf } from "@maxhq/shared/settings/logins";
import { all, type EntityKind } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";

import { ApnsLogin } from "./apns-login";
import { FcmLogin } from "./fcm-login";
import { LOGIN_STEPS } from "./login-steps";
import { Fold } from "./page/fold";

const KINDS: readonly EntityKind[] = ["credential", "device", "device_link", "phone"];

const KeyFold = ({
	service,
	title,
	children,
}: {
	service: PushService;
	title: string;
	children: ReactNode;
}) => {
	useI18n();
	const view = useViewOf(KINDS);
	const holders = heldOf(view, service).map(({ device }) => deviceName(view, device));
	const waited = holders.length === 0 && all(view, "phone").some((p) => p.service === service);
	// It stays open once you sent the key, with how that went.
	const [starts] = useState(waited);
	return (
		<Fold
			fold={service}
			title={title}
			hint={
				holders.length > 0
					? translate("Set up on {{devices}}", { devices: formatList(holders) })
					: translate("Not set up")
			}
			starts={starts}
		>
			{children}
		</Fold>
	);
};

/** The Apple key iPhone pushes are signed with. */
export const ApnsKey = () => {
	useI18n();
	return (
		<KeyFold service="apns" title={LOGIN_STEPS.apns.title}>
			<ApnsLogin />
		</KeyFold>
	);
};

/** The Firebase key Android pushes are signed with. */
export const FcmKey = () => {
	useI18n();
	return (
		<KeyFold service="fcm" title={FCM_STEPS.title}>
			<FcmLogin />
		</KeyFold>
	);
};
