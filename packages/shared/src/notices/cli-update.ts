// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the bell says of an agent CLI's update: the models a new version
// brought, or why one couldn't install by itself. The device's log has the
// same in English, for pushes and clients from before these.

import type { CliUpdateNotice } from "../bindings";
import { formatList, t } from "../i18n";

/** What an update did, such as "Updated to 2.1.358, with Opus 5.6". */
export const cliUpdateText = ({ version, new_models, failed }: CliUpdateNotice): string => {
	if (failed != null)
		return t("Couldn't update to {{version}}: {{reason}}", { version, reason: failed });
	return new_models && new_models.length > 0
		? t("Updated to {{version}}, with {{models}}", { version, models: formatList(new_models) })
		: t("Updated to {{version}}", { version });
};
