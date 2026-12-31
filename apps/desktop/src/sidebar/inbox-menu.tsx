// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The inbox menus: the one a right-click, Shift+F10 or the ⋯ on an agent's
// row opens, and the Actions menu for the agents you selected. Both offer
// the same things, for one agent or several: settle, snooze, pin, whether
// auto-settle may settle them, and delete for the ones MaxHQ holds. A
// right-click on a selected row acts on the whole selection, and on one
// agent the row's menu also renames it, opens its folder in an editor,
// copies its folder path, branch or session ID, and shows its memory and
// CPU with their settings.

import { useI18n, formatNumber } from "@maxhq/shared/i18n";

import {
	AlarmClock,
	AlarmClockOff,
	Bell,
	BellOff,
	ChevronDown,
	CircleCheck,
	Copy,
	Ellipsis,
	Hourglass,
	Pencil,
	Pin,
	PinOff,
	StepForward,
	Trash2,
	Undo2,
	X,
} from "lucide-react";
import { type ReactElement, type ReactNode, useRef, useState } from "react";

import { IconButton } from "@/components/ui/button";
import { AgentLimitsItems } from "@/agent-limits/menu-items";
import { CopyItem } from "@/agent-view/header-menu";
import { type EditorChoice, OpenInItem, OpenInSetup } from "@/agent-view/open-in";
import { confirmAndDelete } from "@/app/delete-agents";
import { useServices, useUi, useView } from "@/app/services";
import {
	Menu,
	MenuCheckboxItem,
	MenuItem,
	MenuPopup,
	MenuSeparator,
	MenuSubmenu,
	MenuTrigger,
	RightClickMenu,
} from "@/components/ui/menu";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { cn } from "@/lib/utils";
import type { AgentId, Timestamp } from "@maxhq/shared/bindings";
import { NotifySubmenu } from "@/notify/notify-submenu";
import { useNow } from "@maxhq/shared/lib/clock";
import { deletableAgents } from "@maxhq/shared/ui/delete-agents";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";
import { inboxMenu, inboxTargets } from "@maxhq/shared/view/inbox-actions";
import { sessionIdLabel } from "@maxhq/shared/view/copy-agent";

import { ROW_CLOCK_MS } from "./clock";
import { runChoice, runSteps } from "./commands";
import { noticesOf } from "./notices";
import { usePrefs } from "./prefs";
import { snoozeChoices } from "./snooze-choices";

/**
 * The menu's items for these agents. `now` is the render's clock, which the
 * snooze times are worked out from. `onRename` puts Rename first, for one
 * agent, sub-agents included, and `children` go before Delete.
 */
export const InboxMenuItems = ({
	ids,
	now,
	onRename,
	children,
}: {
	ids: readonly AgentId[];
	now: Timestamp;
	onRename?: () => void;
	children?: ReactNode;
}) => {
	const { t } = useI18n();

	const services = useServices();
	const view = useView((s) => s.view);
	const presets = usePrefs((p) => p.snoozePresets);
	const targets = inboxTargets(view, ids);
	const rename = onRename ? (
		<MenuItem icon={Pencil} label={t("Rename")} onClick={onRename} />
	) : null;
	if (targets.length === 0)
		return (
			<>
				{rename}
				{rename && children ? <MenuSeparator /> : null}
				{children}
			</>
		);
	const menu = inboxMenu(view, targets, now);
	const several = targets.length > 1;
	const snoozes = snoozeChoices(services, menu, presets, now);

	const deletable = deletableAgents(view, ids);
	const remove = () => {
		void confirmAndDelete(services, deletable).then((failures) => {
			if (failures.length > 0) noticesOf(services).store.setState({ failures });
		});
	};

	const settling = menu.settle?.steps[0]?.change.change === "settle";
	const pinning = menu.pin?.steps[0]?.change.change === "pin";

	return (
		<>
			{rename ? (
				<>
					{rename}
					<MenuSeparator />
				</>
			) : null}
			{menu.dismiss ? (
				<MenuItem
					icon={BellOff}
					label={menu.dismiss.label}
					onClick={() => runChoice(services, menu.dismiss)}
				/>
			) : null}
			{menu.putBack ? (
				<MenuItem
					icon={Bell}
					label={menu.putBack.label}
					onClick={() => runChoice(services, menu.putBack)}
				/>
			) : null}
			{menu.settle ? (
				<MenuItem
					icon={settling ? CircleCheck : Undo2}
					label={menu.settle.label}
					keys={settling ? keyHint(SHORTCUTS.settle) : undefined}
					onClick={() => runChoice(services, menu.settle)}
				/>
			) : null}
			{menu.wake ? (
				<MenuItem
					icon={AlarmClockOff}
					label={menu.wake.label}
					onClick={() => runChoice(services, menu.wake)}
				/>
			) : null}
			{menu.snooze && snoozes ? (
				<MenuSubmenu
					icon={AlarmClock}
					label={
						several
							? t("Snooze ({{length}})", { length: formatNumber(menu.snooze.length) })
							: t("Snooze")
					}
				>
					{snoozes.times.map((choice) => (
						<MenuItem key={choice.id} label={choice.label} onClick={choice.run} />
					))}
					{snoozes.times.length > 0 ? <MenuSeparator /> : null}
					<MenuItem label={snoozes.custom.label} onClick={snoozes.custom.run} />
				</MenuSubmenu>
			) : null}
			{menu.pin ? (
				<MenuItem
					icon={pinning ? Pin : PinOff}
					label={menu.pin.label}
					keys={keyHint(SHORTCUTS.pin)}
					onClick={() => runChoice(services, menu.pin)}
				/>
			) : null}
			<MenuSeparator />
			<MenuCheckboxItem
				icon={Hourglass}
				label={t("Auto-settle when idle")}
				detail={menu.keptActive}
				end={menu.autoSettle === "mixed" ? t("Some") : null}
				checked={menu.autoSettle === "on"}
				onCheckedChange={(on) =>
					runChoice(services, on ? menu.autoSettleOn : menu.autoSettleOff)
				}
			/>
			{menu.continueOn || menu.continueOff ? (
				<MenuCheckboxItem
					icon={StepForward}
					label={t("Continue after the limit")}
					end={menu.continueAtLimit === "mixed" ? t("Some") : null}
					checked={menu.continueAtLimit === "on"}
					onCheckedChange={(on) =>
						runChoice(services, on ? menu.continueOn : menu.continueOff)
					}
				/>
			) : null}
			{menu.notify ? (
				<NotifySubmenu
					choices={menu.notify.choices}
					picked={menu.notify.picked}
					now={menu.notify.now}
					onPick={(level) =>
						runSteps(services, [
							{
								agents: menu.notify?.agents ?? [],
								change: { change: "notify", level },
							},
						])
					}
				/>
			) : null}
			{children ? (
				<>
					<MenuSeparator />
					{children}
				</>
			) : null}
			{deletable.length > 0 ? (
				<>
					<MenuSeparator />
					<MenuItem
						icon={Trash2}
						label={
							several
								? t("Delete ({{length}})", {
										length: formatNumber(deletable.length),
									})
								: t("Delete")
						}
						danger
						onClick={remove}
					/>
				</>
			) : null}
		</>
	);
};

// Open in, and the Copy submenu, for one agent.
const AgentItems = ({
	agent,
	onAsk,
}: {
	agent: AgentId;
	onAsk: (editor: EditorChoice) => void;
}) => {
	const { t } = useI18n();

	const services = useServices();
	const found = useView((s) => s.view.tables.agent.get(agent));
	const workspace = useView((s) =>
		found ? s.view.tables.workspace.get(found.workspace) : undefined
	);
	if (!found) return null;
	const path = workspace?.location.path;
	const session = found.vendor_session_id;
	return (
		<>
			{workspace ? (
				<OpenInItem
					workspace={workspace.id}
					agent={found.id}
					onAsk={onAsk}
					onFail={(text) => showFailure(noticesOf(services), text)}
				/>
			) : null}
			{path || found.branch || session ? (
				<MenuSubmenu icon={Copy} label={t("Copy")}>
					{path ? <CopyItem label={t("Folder path")} text={path} /> : null}
					{found.branch ? <CopyItem label={t("Branch")} text={found.branch} /> : null}
					{session ? (
						<CopyItem label={sessionIdLabel(found.vendor)} text={session} />
					) : null}
				</MenuSubmenu>
			) : null}
		</>
	);
};

// The row's own agent, or the whole selection when the row is in it. It
// reads the clock itself, as it shows only while the menu is open, so the
// row needn't take the time.
const RowMenuItems = ({
	agent,
	onRename,
	onAsk,
}: {
	agent: AgentId;
	onRename: () => void;
	onAsk: (editor: EditorChoice) => void;
}) => {
	useI18n();

	const services = useServices();
	const now = useNow(ROW_CLOCK_MS);
	const picked = useUi((s) => s.picked);
	const ids = picked.has(agent) ? [...picked] : [agent];
	const one = ids.length === 1;
	return (
		<InboxMenuItems ids={ids} now={now} onRename={one ? onRename : undefined}>
			{one ? (
				<>
					<AgentItems agent={agent} onAsk={onAsk} />
					<AgentLimitsItems
						agent={agent}
						onFail={(text) => showFailure(noticesOf(services), text)}
					/>
				</>
			) : null}
		</InboxMenuItems>
	);
};

/** Whether a key opens a focused element's menu. */
export const opensMenu = (e: { key: string; shiftKey: boolean }): boolean =>
	e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");

/**
 * Gives a row its menu. `children` is the row, which a right-click, Shift+F10
 * or a ⋯ button opens the menu from. The ⋯ shows on hover, while its menu is
 * open and on the `selected` row. The row leaves room for it then, by this
 * wrapper's hover and `data-open`. `onRename` turns the title into a field.
 */
export const RowMenu = ({
	agent,
	selected,
	onRename,
	children,
}: {
	agent: AgentId;
	selected: boolean;
	onRename: () => void;
	children: ReactElement;
}) => {
	const { t } = useI18n();

	const services = useServices();
	const [open, setOpen] = useState(false);
	// An editor that asks about the SSH setup first. The menu has closed by
	// then, so the question lives here.
	const [asking, setAsking] = useState<EditorChoice | null>(null);
	const workspace = useView((s) => s.view.tables.agent.get(agent)?.workspace);
	const wrapper = useRef<HTMLDivElement>(null);
	const items = <RowMenuItems agent={agent} onRename={onRename} onAsk={setAsking} />;
	return (
		<div
			ref={wrapper}
			data-open={open || undefined}
			className="group/agent-row relative shrink-0"
			onKeyDown={(e) => {
				if (!opensMenu(e) || e.target !== wrapper.current?.firstElementChild) return;
				e.preventDefault();
				setOpen(true);
			}}
		>
			<RightClickMenu items={items} width="md">
				{children}
			</RightClickMenu>
			<Menu open={open} onOpenChange={setOpen}>
				{/* For the pointer only: the keyboard has Shift+F10 on the row. */}
				<MenuTrigger
					aria-hidden
					tabIndex={-1}
					title={t("More")}
					className={cn(
						"hit absolute top-1/2 right-1 grid size-5 -translate-y-1/2 place-items-center rounded-[5px] text-muted-foreground opacity-0 outline-none group-hover/agent-row:opacity-100 hover:bg-border hover:text-foreground data-popup-open:bg-border data-popup-open:text-foreground data-popup-open:opacity-100",
						selected && "opacity-100"
					)}
				>
					<Ellipsis aria-hidden size={13} strokeWidth={2.2} />
				</MenuTrigger>
				<MenuPopup
					align="end"
					// Back to the row, since the ⋯ hides once the pointer leaves.
					finalFocus={() => {
						const row = wrapper.current?.firstElementChild;
						return row instanceof HTMLElement ? row : false;
					}}
				>
					{items}
				</MenuPopup>
			</Menu>
			{asking && workspace ? (
				<OpenInSetup
					workspace={workspace}
					editor={asking}
					onClose={() => setAsking(null)}
					onFail={(text) => showFailure(noticesOf(services), text)}
				/>
			) : null}
		</div>
	);
};

// The Actions menu's items, on the clock while the menu is open.
const SelectionItems = ({ ids }: { ids: readonly AgentId[] }) => (
	<InboxMenuItems ids={ids} now={useNow(ROW_CLOCK_MS)} />
);

/** The bar for the agents you selected, with their Actions menu. Hidden when none are. */
export const SelectionBar = () => {
	const { t } = useI18n();

	const picked = useUi((s) => s.picked);
	const clearPicked = useUi((s) => s.clearPicked);
	if (picked.size === 0) return null;
	return (
		<div className="mx-1 mt-1.5 flex h-[30px] shrink-0 items-center gap-1 rounded-[7px] border border-track pr-1 pl-2 text-xs">
			<span className="min-w-0 flex-1 truncate text-secondary-foreground">
				{t("{{countText}} agents selected", {
					count: picked.size,
					countText: formatNumber(picked.size),
				})}
			</span>
			<Menu>
				<MenuTrigger className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-md px-1.5 text-secondary-foreground outline-none hover:bg-border hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-border data-popup-open:text-foreground">
					{t("Actions")}
					<ChevronDown aria-hidden className="size-[9px]" strokeWidth={2.6} />
				</MenuTrigger>
				<MenuPopup side="top" align="end">
					<SelectionItems ids={[...picked]} />
				</MenuPopup>
			</Menu>
			<IconButton
				icon={X}
				label={t("Clear the selection")}
				title={t("Clear the selection (Esc)")}
				onClick={clearPicked}
			/>
		</div>
	);
};
