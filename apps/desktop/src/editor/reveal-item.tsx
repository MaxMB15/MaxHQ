// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The menu line that shows a file in Finder, or the system's file manager,
// for a checkout on this computer.

import { FolderSearch } from "lucide-react";

import { useServices } from "@/app/services";
import { MenuItem } from "@/components/ui/menu";
import { revealFile } from "@/native/files";
import { inApp } from "@/native/platform";
import { noticesOf } from "@/sidebar/notices";
import type { FilesAt } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";

import { onThisComputer } from "./sessions";

/** The line for the file at `path` on the disk, or nothing for one elsewhere. */
export const RevealItem = ({ at, path }: { at: FilesAt; path: string | null }) => {
	const { t } = useI18n();
	const services = useServices();
	if (path === null || !inApp() || !onThisComputer(services.view.getState().view, at))
		return null;
	return (
		<MenuItem
			icon={FolderSearch}
			label={t("Reveal in Finder")}
			onClick={() =>
				void revealFile(path).catch((error: unknown) =>
					showFailure(
						noticesOf(services),
						error instanceof Error ? error.message : String(error)
					)
				)
			}
		/>
	);
};
