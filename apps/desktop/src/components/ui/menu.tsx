// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Every menu of the app: its panel, its lines, and what a line can hold
// beside its words. The panel stops at the window's edge and scrolls from
// there, and an item takes the popover's own highlight, so neither has to be
// thought of where a menu is made. `Menu` holds a trigger and a `MenuPopup`,
// and `RightClickMenu` opens the same lines from a right-click.

import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { Check, ChevronRight, type LucideIcon } from "lucide-react";
import { isValidElement, type ReactElement, type ReactNode } from "react";

import { cn } from "@/lib/utils";

const PANEL =
	"max-h-(--available-height) overflow-y-auto overscroll-contain has-[[data-menu-foot]]:scroll-pb-20 rounded-panel border border-input bg-popover p-[5px] text-popover-foreground shadow-menu outline-none";

const WIDTH = {
	sm: "w-menu-sm",
	md: "w-menu-md",
	lg: "w-menu-lg",
	/** A list of titles, such as commits. */
	xl: "w-menu-xl",
	/** As wide as its longest line. */
	fit: "w-max max-w-menu-lg min-w-menu-sm",
} as const;

/** The look of a menu's panel, for a list that isn't a `MenuPopup`. */
export const MENU_POPUP = cn(PANEL, WIDTH.lg);

/** The look of one item in a menu. */
export const MENU_ITEM =
	"flex cursor-default items-center gap-2.5 rounded-md px-2 py-1.5 outline-none select-none data-checked:bg-selected data-disabled:opacity-50 data-highlighted:bg-accent";

/** Holds a trigger and the menu it opens on click. */
export const Menu = MenuPrimitive.Root;

/** The button that opens the menu. `render` takes the button to draw. */
export const MenuTrigger = MenuPrimitive.Trigger;

type PanelProps = Omit<MenuPrimitive.Popup.Props, "className"> &
	Pick<MenuPrimitive.Positioner.Props, "side" | "align" | "sideOffset" | "anchor"> & {
		width?: keyof typeof WIDTH;
		/** Hides the menu while what it hangs on is scrolled out of sight. */
		hidesWithAnchor?: boolean;
	};

const Panel = ({
	side,
	align,
	sideOffset,
	anchor,
	width = "md",
	hidesWithAnchor = false,
	...props
}: PanelProps) => (
	<MenuPrimitive.Portal>
		<MenuPrimitive.Positioner
			side={side}
			align={align}
			sideOffset={sideOffset}
			anchor={anchor}
			className={cn("z-[130]", hidesWithAnchor && "data-[anchor-hidden]:hidden")}
		>
			<MenuPrimitive.Popup
				className={cn(PANEL, WIDTH[width], "font-sans text-control")}
				{...props}
			/>
		</MenuPrimitive.Positioner>
	</MenuPrimitive.Portal>
);

/** The menu itself, under its trigger unless `side` says otherwise. */
export const MenuPopup = ({
	side = "bottom",
	align = "start",
	sideOffset = 6,
	...props
}: PanelProps) => <Panel side={side} align={align} sideOffset={sideOffset} {...props} />;

/** Opens `items` as a menu from a right-click on `children`, or leaves it be with none. */
export const RightClickMenu = ({
	items,
	width = "sm",
	children,
}: {
	items: ReactNode;
	width?: PanelProps["width"];
	children: ReactElement;
}) =>
	items === null ? (
		children
	) : (
		<ContextMenuPrimitive.Root>
			<ContextMenuPrimitive.Trigger render={children} />
			<Panel width={width}>{items}</Panel>
		</ContextMenuPrimitive.Root>
	);

/** What a line of a menu shows. */
type Line = {
	/** Its icon, or an element drawn as it is, such as a spinner. */
	icon?: LucideIcon | ReactElement;
	label: ReactNode;
	/** What it does or where it goes, under the label. */
	detail?: ReactNode;
	/** What stands at its end, such as a count or the value it has now. */
	end?: ReactNode;
	/** Its shortcut, as `keyHint` words it. */
	keys?: string;
	/** Whether it throws something away. */
	danger?: boolean;
};

const LineBody = ({
	icon: Icon,
	label,
	detail,
	end,
	keys,
	danger = false,
	children,
}: Line & { children?: ReactNode }) => (
	<>
		{Icon === undefined || isValidElement(Icon) ? (
			Icon
		) : (
			<Icon
				aria-hidden
				className={cn(
					"size-icon shrink-0 stroke-icon",
					danger ? "text-status-error-text" : "text-secondary-foreground"
				)}
			/>
		)}
		<span className="flex min-w-0 flex-1 flex-col gap-px">
			<span
				className={cn(
					"line-clamp-2 text-control font-[550] wrap-anywhere",
					danger && "text-status-error-text"
				)}
			>
				{label}
			</span>
			{detail ? <span className="text-detail text-muted-foreground">{detail}</span> : null}
		</span>
		{end === undefined || end === null ? null : (
			<span className="shrink-0 text-detail text-muted-foreground tabular-nums">{end}</span>
		)}
		{keys ? (
			<kbd
				aria-hidden
				className="shrink-0 pl-1.5 font-mono text-detail text-muted-foreground"
			>
				{keys}
			</kbd>
		) : null}
		{children}
	</>
);

// Typing jumps to the item whose label starts so, not to one whose detail
// happens to come first in its text.
const typedAs = (label: ReactNode) => (typeof label === "string" ? label : undefined);

/** A line that only tells, such as a process that can't be stopped. */
export const MenuNote = (line: Line) => (
	<div className="flex items-center gap-2.5 px-2 py-1.5 select-none">
		<LineBody {...line} />
	</div>
);

/** A line that does something, or a link when `render` gives an `<a>`. */
export const MenuItem = ({
	icon,
	label,
	detail,
	end,
	keys,
	danger,
	children,
	...props
}: Line & Omit<MenuPrimitive.Item.Props, "label" | "className">) => (
	<MenuPrimitive.Item label={typedAs(label)} className={MENU_ITEM} {...props}>
		<LineBody {...{ icon, label, detail, end, keys, danger }}>{children}</LineBody>
	</MenuPrimitive.Item>
);

const TICK = "flex size-icon shrink-0 items-center justify-center";
const Tick = () => <Check aria-hidden className="size-icon text-primary" strokeWidth={2.6} />;

/** A line that turns something on or off, with a tick at its end while it's on. */
export const MenuCheckboxItem = ({
	icon,
	label,
	detail,
	end,
	...props
}: Line & Omit<MenuPrimitive.CheckboxItem.Props, "label" | "className" | "children">) => (
	<MenuPrimitive.CheckboxItem
		closeOnClick
		label={typedAs(label)}
		className={MENU_ITEM}
		{...props}
	>
		<LineBody {...{ icon, label, detail, end }}>
			<span className={TICK}>
				<MenuPrimitive.CheckboxItemIndicator>
					<Tick />
				</MenuPrimitive.CheckboxItemIndicator>
			</span>
		</LineBody>
	</MenuPrimitive.CheckboxItem>
);

/** Lines of which one is on. */
export const MenuRadioGroup = MenuPrimitive.RadioGroup;

/** One line of a `MenuRadioGroup`, with a tick at its end while it's on. */
export const MenuRadioItem = ({
	icon,
	label,
	detail,
	end,
	...props
}: Line & Omit<MenuPrimitive.RadioItem.Props, "label" | "className" | "children">) => (
	<MenuPrimitive.RadioItem label={typedAs(label)} className={MENU_ITEM} {...props}>
		<LineBody {...{ icon, label, detail, end }}>
			<span className={TICK}>
				<MenuPrimitive.RadioItemIndicator>
					<Tick />
				</MenuPrimitive.RadioItemIndicator>
			</span>
		</LineBody>
	</MenuPrimitive.RadioItem>
);

/** A line that opens `children` as a menu beside it. */
export const MenuSubmenu = ({
	icon,
	label,
	end,
	width,
	children,
}: Line & { width?: PanelProps["width"]; children: ReactNode }) => (
	<MenuPrimitive.SubmenuRoot>
		<MenuPrimitive.SubmenuTrigger label={typedAs(label)} className={MENU_ITEM}>
			<LineBody {...{ icon, label, end }}>
				<ChevronRight
					aria-hidden
					size={12}
					strokeWidth={2.4}
					className="shrink-0 text-secondary-foreground"
				/>
			</LineBody>
		</MenuPrimitive.SubmenuTrigger>
		<Panel side="right" align="start" sideOffset={4} width={width}>
			{children}
		</Panel>
	</MenuPrimitive.SubmenuRoot>
);

/**
 * The last items of a long menu, after a line across. They stay in sight at
 * its end while the rest scrolls behind them.
 */
export const MenuFoot = ({ children }: { children: ReactNode }) => (
	<div
		data-menu-foot=""
		className="sticky -bottom-[5px] -mx-[5px] -mb-[5px] bg-popover px-[5px] pb-[5px]"
	>
		<MenuSeparator />
		{children}
	</div>
);

/** A line across, between groups. */
export const MenuSeparator = () => (
	<MenuPrimitive.Separator className="mx-1 my-[5px] h-px bg-border" />
);
