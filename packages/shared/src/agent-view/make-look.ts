// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Asking a device what it could make for an agent that moves there, for the
// Move to dialog on both apps. It asks once for each device, account and
// model, and an answer that comes after you picked another is left out.

import { useEffect, useState } from "react";

import { failureLine } from "../data/failure";
import type { DataSource } from "../data/source";
import { t } from "../i18n";

import type { MakeLook, MakeWanted } from "./move-agent";

/** What `wanted`'s device says it could make. It never throws. */
export const lookForPlace = (
	source: Pick<DataSource, "lookAtMake">,
	wanted: MakeWanted
): Promise<MakeLook> => {
	const none = (reason: string): MakeLook => ({ for: wanted.key, offer: null, reason });
	const couldNot = () => t("Couldn't ask what MaxHQ could make there.");
	return source
		.lookAtMake(wanted.home, wanted.agent, wanted.from, wanted.to, wanted.account, wanted.model)
		.then(
			(result) =>
				result.status === "ok" && result.data.status === "could_make"
					? { for: wanted.key, offer: result.data.offer, reason: null }
					: none(failureLine(result) ?? couldNot()),
			(error: unknown) =>
				none(error instanceof Error && error.message ? error.message : couldNot())
		);
};

/** The answer for `wanted`, or null until it's there or when nothing is asked. */
export const useMakeLook = (
	source: Pick<DataSource, "lookAtMake">,
	wanted: MakeWanted | null
): MakeLook | null => {
	const [look, setLook] = useState<MakeLook | null>(null);
	const key = wanted?.key ?? null;
	useEffect(() => {
		if (!wanted) return;
		let current = true;
		void lookForPlace(source, wanted).then((found) => {
			if (current) setLook(found);
		});
		return () => {
			current = false;
		};
		// The key stands for the rest of it.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [source, key]);
	return look?.for === key ? look : null;
};
