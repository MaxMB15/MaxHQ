// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Asks the app's network module, in modules/maxhq-network, whether iOS lets
// MaxHQ on the phone's local network, for a device page. Android and a
// build from before the module have none, and the answer stays unknown.

import { requireOptionalNativeModule } from "expo";
import { useEffect, useState } from "react";

import type { DeviceLink } from "@maxhq/shared/bindings";
import type { LocalNetworkAccess, PhoneNetwork } from "@maxhq/shared/status/phone-network";

import { localNetworkOf, localNetworkQuestion } from "./local-network";

type MaxhqNetwork = { localNetwork(host: string, port: number): Promise<string> };

const native = requireOptionalNativeModule<MaxhqNetwork>("MaxhqNetwork");

/**
 * Whether iOS lets MaxHQ reach `link`'s local address, asked again with
 * each failure while the link isn't connected and the phone is on Wi-Fi.
 * The last answer stays while the next ask runs, so the page doesn't
 * flicker.
 */
export const useLocalNetwork = (
	link: DeviceLink | undefined,
	phone: PhoneNetwork | null
): LocalNetworkAccess => {
	const question = native && link ? localNetworkQuestion(link, phone) : null;
	const [answer, setAnswer] = useState<LocalNetworkAccess>("unknown");
	const key = question?.key ?? null;
	const host = question?.host;
	const port = question?.port;
	useEffect(() => {
		if (!native || key === null || host === undefined || port === undefined) return;
		let current = true;
		native
			.localNetwork(host, port)
			.then((said) => {
				if (current) setAnswer(localNetworkOf(said));
			})
			.catch((error: unknown) => {
				console.warn("Couldn't ask about the local network", error);
			});
		return () => {
			current = false;
		};
	}, [key, host, port]);
	return question === null ? "unknown" : answer;
};
