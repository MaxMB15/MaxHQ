// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which notifications reach you, as a submenu of an agent's or a project's
// menu: Default, which leaves it to the settings and says what those come
// to, or a choice of its own. The choices and the words are shared with the
// phone.

import { Menu } from "@base-ui/react/menu";
import { Bell, ChevronRight } from "lucide-react";

import type { NotifyLevel } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import type { NotifyChoice } from "@maxhq/shared/notices/quiet";

import { MENU_ITEM, MENU_POPUP } from "@/composer";
import { Tick } from "@/composer/pickers";
import { cn } from "@/lib/utils";

const ICON = "shrink-0 text-secondary-foreground";
const LABEL = "min-w-0 flex-1 truncate text-[12.5px] font-[550]";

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
		<Menu.SubmenuRoot>
			<Menu.SubmenuTrigger className={MENU_ITEM}>
				<Bell aria-hidden size={13} strokeWidth={2} className={ICON} />
				<span className={LABEL}>{t("Notifications")}</span>
				{now ? (
					<span className="max-w-[96px] shrink-0 truncate text-[11px] text-muted-foreground">
						{now}
					</span>
				) : null}
				<ChevronRight aria-hidden size={12} strokeWidth={2.4} className={ICON} />
			</Menu.SubmenuTrigger>
			<Menu.Portal>
				<Menu.Positioner side="right" align="start" sideOffset={4} className="z-[130]">
					<Menu.Popup className={cn(MENU_POPUP, "w-[240px]")}>
						<Menu.RadioGroup
							value={value}
							onValueChange={(next: string) => {
								const choice = choices.find(({ level }) => valueOf(level) === next);
								if (choice && next !== value) onPick(choice.level);
							}}
						>
							{choices.map(({ level, label, detail }) => (
								<Menu.RadioItem
									key={valueOf(level)}
									value={valueOf(level)}
									className={MENU_ITEM}
								>
									<span className="flex min-w-0 flex-1 flex-col gap-px">
										<span className={LABEL}>{label}</span>
										{detail ? (
											<span className="text-[11px] text-muted-foreground">
												{detail}
											</span>
										) : null}
									</span>
									<Tick />
								</Menu.RadioItem>
							))}
						</Menu.RadioGroup>
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.SubmenuRoot>
	);
};
