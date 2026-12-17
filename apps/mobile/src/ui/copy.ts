// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import * as Clipboard from "expo-clipboard";

import { t } from "@maxhq/shared/i18n";

import { notify, notifyError } from "./notice";

/** Copies `text`, such as a path or an ID, and says so in a toast. */
export const copyText = (text: string): void =>
	void Clipboard.setStringAsync(text).then(
		() => notify(t("Copied"), { detail: text }),
		() => notifyError(t("Couldn't copy"))
	);
