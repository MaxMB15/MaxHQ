// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files of your request that go along with an item of a plan, each as
// its picture or its kind's mark with its name.

import type { AttachmentRef } from "@maxhq/shared/bindings";
import { previewOf } from "@maxhq/shared/agent-view/pictures";
import { useI18n } from "@maxhq/shared/i18n";
import { fileLabel } from "@maxhq/shared/pills/label";
import { File, FileText, Folder, Image } from "lucide-react";

const ICON = { pdf: FileText, file: File, folder: Folder, image: Image } as const;

/** The files, or nothing when none go along. */
export const StepFiles = ({ files }: { files: readonly AttachmentRef[] }) => {
	const { t } = useI18n();
	if (files.length === 0) return null;
	return (
		<ul aria-label={t("Files that go along")} className="mt-1 flex flex-wrap gap-1.5">
			{files.map((file) => {
				const Icon = ICON[file.kind];
				const preview = previewOf(file);
				return (
					<li
						key={file.id}
						title={file.name}
						className="flex h-6 max-w-[220px] min-w-0 items-center gap-1.5 rounded-[5px] border border-input bg-card pr-2 pl-1 text-[11.5px] text-secondary-foreground"
					>
						{preview ? (
							<img
								src={preview}
								alt=""
								className="size-4 shrink-0 rounded-[3px] object-cover"
							/>
						) : (
							<Icon
								aria-hidden
								size={13}
								strokeWidth={1.8}
								className="shrink-0 text-muted-foreground"
							/>
						)}
						<span className="truncate">{fileLabel(file, undefined)}</span>
					</li>
				);
			})}
		</ul>
	);
};
