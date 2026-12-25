// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The switch that waits for the agent's turn to end, as a pill above the
// messages that wait behind it, such as "Opus 5.6 after this turn". It
// opens a menu that makes the switch now or takes it back, which its × does
// at once. The model picker lists the same choices over its models.

import { Menu } from "@base-ui/react/menu";
import { ChevronDown, Repeat2, TriangleAlert, X } from "lucide-react";

import { CANCEL_SWITCH, type SwitchLook } from "@maxhq/shared/agent-view/switching";
import type { SwitchAsk } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { MENU_POPUP, SwitchItems } from "./pickers";

const PART =
	"inline-flex h-full items-center outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50";

/** The agent's queued switch, or nothing when it has none. */
export const SwitchPill = ({
	look,
	busy,
	onAsk,
}: {
	look: SwitchLook | null;
	/** Whether something you asked of it is under way. */
	busy: boolean;
	onAsk: (ask: SwitchAsk) => void;
}) => {
	useI18n();
	if (look === null) return null;
	const failed = look.failure !== null;
	const Icon = failed ? TriangleAlert : Repeat2;
	return (
		<div className="mb-2 flex justify-end">
			<div
				role="group"
				aria-label={translate("Queued switch")}
				className={cn(
					"inline-flex h-[24px] max-w-full items-stretch overflow-hidden rounded-md border text-[11.5px]",
					failed
						? "border-status-error-text/40 text-status-error-text"
						: "border-input bg-secondary text-secondary-foreground"
				)}
			>
				<Menu.Root>
					<Tooltip content={look.failure}>
						<Menu.Trigger
							disabled={busy}
							className={cn(PART, "min-w-0 gap-[6px] pr-1.5 pl-2")}
						>
							<Icon aria-hidden className="size-3 shrink-0" strokeWidth={2.2} />
							<span className="truncate">{look.text}</span>
							<ChevronDown
								aria-hidden
								className="size-[9px] shrink-0"
								strokeWidth={2.6}
							/>
						</Menu.Trigger>
					</Tooltip>
					<Menu.Portal>
						<Menu.Positioner side="top" align="end" sideOffset={6} className="z-[130]">
							<Menu.Popup className={MENU_POPUP}>
								{look.failure !== null && (
									<p className="px-2 pt-[5px] pb-1.5 text-[11px] text-status-error-text">
										{look.failure}
									</p>
								)}
								<SwitchItems actions={look.actions} onAsk={onAsk} />
							</Menu.Popup>
						</Menu.Positioner>
					</Menu.Portal>
				</Menu.Root>
				<Tooltip content={CANCEL_SWITCH.label}>
					<button
						type="button"
						aria-label={CANCEL_SWITCH.label}
						disabled={busy}
						className={cn(PART, "border-l border-input px-1.5")}
						onClick={() => onAsk(CANCEL_SWITCH.ask)}
					>
						<X aria-hidden className="size-3" strokeWidth={2.4} />
					</button>
				</Tooltip>
			</div>
		</div>
	);
};
