// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which notifications reach you, as a submenu of an agent's or a project's
// menu: Default, which leaves it to the settings and says what those come
// to, or a choice of its own. The choices and the words are shared with the
// phone.

import { Bell } from "lucide-react";

import type { NotifyLevel } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import type { NotifyChoice } from "@maxhq/shared/notices/quiet";

import { MenuRadioGroup, MenuRadioItem, MenuSubmenu } from "@/components/ui/menu";

/** The radio value of a choice: its level, or "default" for none. */
const valueOf = (level: NotifyLevel | null): string => level ?? "default";

/** The submenu. `now` shows beside its name, when there's something to say. */
export const NotifySubmenu = ({
	choices,
	picked,
	now,
	onPick,
}: {
	choices: readonly NotifyChoice[];
	picked: NotifyLevel | null | "mixed";
	now?: string;
	onPick: (level: NotifyLevel | null) => void;
}) => {
	const { t } = useI18n();
	const value = picked === "mixed" ? "" : valueOf(picked);
	return (
		<MenuSubmenu
			icon={Bell}
			label={t("Notifications")}
			end={now ? <span className="block max-w-[96px] truncate">{now}</span> : null}
		>
			<MenuRadioGroup
				value={value}
				onValueChange={(next: string) => {
					const choice = choices.find(({ level }) => valueOf(level) === next);
					if (choice && next !== value) onPick(choice.level);
				}}
			>
				{choices.map(({ level, label, detail }) => (
					<MenuRadioItem
						key={valueOf(level)}
						value={valueOf(level)}
						label={label}
						detail={detail}
					/>
				))}
			</MenuRadioGroup>
		</MenuSubmenu>
	);
};
