// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Every dialog of the app: one box at one place, over a page it dims, also
// when it opens from Settings or from another dialog. Escape and a click
// beside it close it, or only Escape on an `alert`. Focus starts on a form's
// first control, and without a form on the button that closes it, or else on
// the box itself. So Return right after a question opens never says yes to what
// you haven't read, and stray keys never do: see `useMeantKeys`. It waits for
// you to stop typing before it opens, and keys pressed in it stay in it. Return
// in a field sends its `DialogForm`, unless that's `careful`. Closing it gives
// focus back to what had it.

import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { type FormEvent, type ReactNode, useRef } from "react";

import { Button, type ButtonProps, IconButton } from "@/components/ui/button";
import { carefulKeys } from "@/lib/careful-form";
import { useAfterTyping, useMeantKeys } from "@/lib/meant-keys";
import { cn } from "@/lib/utils";
import { t } from "@maxhq/shared/i18n";

/** The dimmed page behind a dialog. */
export const BACKDROP =
	"fixed inset-0 z-[130] bg-scrim transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0";

// What floats shares one layer, so whatever opened last is on top: a menu over
// the dialog it's in, and a question over both.
const BOX =
	"fixed top-[12vh] left-1/2 z-[130] max-h-[calc(88vh-16px)] -translate-x-1/2 overflow-y-auto rounded-dialog border border-input bg-card p-5 shadow-popup outline-none";

const WIDTH = {
	/** A question, or a form of a field or two. */
	sm: "w-[min(var(--container-dialog-sm),calc(100vw-32px))]",
	/** A form. */
	md: "w-[min(var(--container-dialog-md),calc(100vw-32px))]",
	/** A list, or a form with a lot in it. */
	lg: "w-[min(var(--container-dialog-lg),calc(100vw-32px))]",
	/** A text or a diff to read. */
	xl: "w-[min(var(--container-dialog-xl),calc(100vw-32px))]",
} as const;

/** The look of a dialog's box, for one that isn't a `Dialog`. */
export const POPUP = cn(BOX, WIDTH.md);

// Marks the buttons that close a dialog. `data-dialog-start` on something else
// in it, such as a list to pick from, starts the focus there instead.
const CLOSES = "data-dialog-close";

const startsAt = (box: HTMLElement | null): HTMLElement | true => {
	const start = box?.querySelector<HTMLElement>("[data-dialog-start]");
	if (start || !box || box.querySelector("form")) return start ?? true;
	return box.querySelector<HTMLElement>(`[${CLOSES}]:not(:disabled)`) ?? box;
};

type BoxProps = Pick<
	DialogPrimitive.Popup.Props,
	"aria-label" | "className" | "finalFocus" | "onKeyDown" | "style" | "children"
>;

const Box = ({ summoned, onKeyDown, ...popup }: BoxProps & { summoned: boolean }) => {
	const box = useRef<HTMLDivElement>(null);
	const { guard } = useMeantKeys<HTMLDivElement>(undefined, summoned);
	return (
		<DialogPrimitive.Popup
			ref={box}
			initialFocus={() => startsAt(box.current)}
			{...guard}
			onKeyDown={(event) => {
				onKeyDown?.(event);
				// React hands them on to what it opened from, such as a card they'd
				// answer. The app's own shortcuts still hear theirs.
				if (!event.metaKey && !event.ctrlKey) event.stopPropagation();
			}}
			{...popup}
		/>
	);
};

/** A dialog, open while `open` is. */
export const Dialog = ({
	open,
	onOpenChange,
	onOpenChangeComplete,
	alert = false,
	instant = false,
	size = "md",
	className,
	children,
	...popup
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onOpenChangeComplete?: (open: boolean) => void;
	/** Whether it asks something that a click beside it mustn't answer. */
	alert?: boolean;
	/**
	 * Whether a key of yours opens and closes it in passing, as the palette's
	 * does. It dims the page at once and takes your keys from the start.
	 */
	instant?: boolean;
	size?: keyof typeof WIDTH;
	className?: string;
	children: ReactNode;
} & Pick<BoxProps, "aria-label" | "finalFocus" | "onKeyDown" | "style">) => {
	const Root = alert ? AlertDialogPrimitive.Root : DialogPrimitive.Root;
	return (
		<Root
			open={useAfterTyping(open)}
			onOpenChange={(next) => onOpenChange(next)}
			onOpenChangeComplete={onOpenChangeComplete}
		>
			<DialogPrimitive.Portal>
				{/* Forced, as one inside another dialog leaves it out otherwise. */}
				<DialogPrimitive.Backdrop
					forceRender
					className={cn(BACKDROP, instant && "transition-none")}
				/>
				<Box summoned={instant} className={cn(BOX, WIDTH[size], className)} {...popup}>
					{children}
				</Box>
			</DialogPrimitive.Portal>
		</Root>
	);
};

/** A dialog's title, which also names it for screen readers. */
export const DialogTitle = (props: Omit<DialogPrimitive.Title.Props, "className">) => (
	<DialogPrimitive.Title
		className="text-title font-[650] wrap-anywhere text-foreground-strong"
		{...props}
	/>
);

/** A dialog's title with what it does, or what saying yes means, under it. */
export const DialogHeader = ({
	title,
	description,
	end,
	closes = false,
	children,
}: {
	title: ReactNode;
	description?: ReactNode;
	/** What stands across from the title, such as Refresh. */
	end?: ReactNode;
	/** Whether it has the ✕ of a dialog that's only for reading, which needs no footer. */
	closes?: boolean;
	children?: ReactNode;
}) => (
	<div className="flex items-start gap-2">
		<div className="flex min-w-0 flex-1 flex-col gap-1">
			<DialogTitle>{title}</DialogTitle>
			{description ? (
				<DialogPrimitive.Description className="text-control wrap-anywhere text-muted-foreground">
					{description}
				</DialogPrimitive.Description>
			) : null}
			{children}
		</div>
		{end}
		{closes ? (
			<DialogPrimitive.Close
				{...{ [CLOSES]: "" }}
				render={<IconButton icon={X} label={t("Close")} size="lg" className="-my-1" />}
			/>
		) : null}
	</div>
);

/** What a dialog holds, from its header to its footer. */
export const DialogBody = ({ children }: { children: ReactNode }) => (
	<div className="flex flex-col gap-4">{children}</div>
);

/** The same, as a form that Return in a field sends. */
export const DialogForm = ({
	onSubmit,
	careful = false,
	children,
	...props
}: {
	onSubmit: () => void;
	/**
	 * Whether it publishes, deletes or gives lasting rights, so only ⌘Return
	 * or its own button sends it.
	 */
	careful?: boolean;
	children: ReactNode;
	"aria-label"?: string;
}) => (
	<form
		className="flex flex-col gap-4"
		onSubmit={(event: FormEvent) => {
			event.preventDefault();
			// React hands it on to a form this dialog opened from.
			event.stopPropagation();
			onSubmit();
		}}
		onKeyDown={careful ? carefulKeys : undefined}
		{...props}
	>
		{children}
	</form>
);

/**
 * A dialog's buttons, Cancel first and the one that does its job last. They
 * stay in sight at the bottom while a long dialog scrolls behind them. What
 * sticks counts from inside the box's padding, which the row covers too.
 */
export const DialogFooter = ({ children }: { children: ReactNode }) => (
	<div className="sticky -bottom-5 -mx-5 -mt-2 -mb-5 flex flex-wrap items-center justify-end gap-2 bg-card px-5 pt-2 pb-5">
		{children}
	</div>
);

/** A button that closes the dialog, such as Cancel. */
export const DialogClose = ({ children, ...props }: ButtonProps) => (
	<DialogPrimitive.Close {...{ [CLOSES]: "" }} render={<Button {...props} />}>
		{children}
	</DialogPrimitive.Close>
);
