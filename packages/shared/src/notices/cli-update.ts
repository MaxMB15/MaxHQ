// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the bell says of an agent CLI's update: the models a new version
// brought, or why one couldn't install by itself. The device's log has the
// same in English, for pushes and clients from before these. A push about
// one opens the device's CLIs.

import type { CliUpdateNotice, DeviceId } from "../bindings";
import { formatList, t } from "../i18n";

/** How maxd names a CLI's update where a push names an agent: `cli-update:<device>`. */
const CLI_UPDATE_PUSH = "cli-update:";

/** The device a push about a CLI's update names, or null for a push about anything else. */
export const cliUpdateOfPush = (about: string): DeviceId | null =>
	about.startsWith(CLI_UPDATE_PUSH) ? about.slice(CLI_UPDATE_PUSH.length) || null : null;

/** What an update did, such as "Updated to 2.1.358, with Opus 5.6". */
export const cliUpdateText = ({ version, new_models, failed }: CliUpdateNotice): string => {
	if (failed != null)
		return t("Couldn't update to {{version}}: {{reason}}", { version, reason: failed });
	return new_models && new_models.length > 0
		? t("Updated to {{version}}, with {{models}}", { version, models: formatList(new_models) })
		: t("Updated to {{version}}", { version });
};
