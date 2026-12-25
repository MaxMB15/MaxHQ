// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { focusOn, press, stopClock } from "@/test/keys";

import { Button, buttonLook } from "./button";
import { Checkbox } from "./checkbox";
import { Dialog, DialogClose, DialogFooter, DialogForm, DialogHeader } from "./dialog";

const Opened = ({ children }: { children: ReactNode }) => {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button onClick={() => setOpen(true)}>Ask</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				{children}
			</Dialog>
		</>
	);
};

const open = (children: ReactNode) => {
	render(<Opened>{children}</Opened>);
	const asks = screen.getByRole("button", { name: "Ask" });
	asks.focus();
	fireEvent.click(asks);
	return asks;
};

const QUESTION = (
	<>
		<DialogHeader title="Delete it?" description="It's gone for good." />
		<a href="https://example.com">What's lost</a>
		<DialogFooter>
			<DialogClose>Cancel</DialogClose>
			<Button tone="danger">Delete</Button>
		</DialogFooter>
	</>
);

describe("a dialog", () => {
	it("starts a question on Cancel, and gives focus back once closed", async () => {
		const asks = open(QUESTION);
		expect(screen.getByRole("dialog", { name: "Delete it?" })).toHaveAccessibleDescription(
			"It's gone for good."
		);
		const cancel = screen.getByRole("button", { name: "Cancel" });
		await waitFor(() => expect(cancel).toHaveFocus());
		fireEvent.click(cancel);
		await waitFor(() => expect(asks).toHaveFocus());
	});

	it("starts a form on its first field, and closes on Escape", async () => {
		open(
			<DialogForm onSubmit={() => {}}>
				<input aria-label="Title" />
				<DialogClose>Cancel</DialogClose>
			</DialogForm>
		);
		await waitFor(() => expect(screen.getByRole("textbox")).toHaveFocus());
		fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
	});

	it("dims what's under it, another dialog included", () => {
		render(
			<Dialog open onOpenChange={() => {}}>
				<Dialog open onOpenChange={() => {}}>
					{QUESTION}
				</Dialog>
			</Dialog>
		);
		expect(document.querySelectorAll(".bg-scrim")).toHaveLength(2);
	});

	it("keeps its form's sending from a form it opened from", () => {
		const [outer, inner] = [
			vi.fn((e: { preventDefault: () => void }) => e.preventDefault()),
			vi.fn(),
		];
		render(
			<form onSubmit={outer}>
				<Dialog open onOpenChange={() => {}}>
					<DialogForm onSubmit={inner} aria-label="Inner">
						<input />
					</DialogForm>
				</Dialog>
			</form>
		);
		fireEvent.submit(screen.getByRole("form", { name: "Inner" }));
		expect(inner).toHaveBeenCalledOnce();
		expect(outer).not.toHaveBeenCalled();
	});
});

describe("a dialog and stray keys", () => {
	let later: ReturnType<typeof stopClock>;
	beforeEach(() => {
		later = stopClock();
	});
	afterEach(() => void vi.restoreAllMocks());

	it("starts on the box itself when no button closes it", async () => {
		const pick = vi.fn();
		open(
			<>
				<DialogHeader title="Send it in Auto?" />
				<Button onClick={pick}>Ask first instead</Button>
			</>
		);
		await waitFor(() => expect(screen.getByRole("dialog")).toHaveFocus());
		later();
		press("Enter");
		expect(pick).not.toHaveBeenCalled();
	});

	it("keeps its keys from what it opened from", async () => {
		const [card, window_] = [vi.fn(), vi.fn()];
		window.addEventListener("keydown", window_);
		render(
			<section onKeyDown={card}>
				<Dialog open onOpenChange={() => {}}>
					{QUESTION}
				</Dialog>
			</section>
		);
		const cancel = screen.getByRole("button", { name: "Cancel" });
		await waitFor(() => expect(cancel).toHaveFocus());
		for (const key of ["3", "Enter", "a"]) press(key);
		expect(card).not.toHaveBeenCalled();
		// The app's own keys still work over it, such as the ones that keep it from reloading.
		press("r", { metaKey: true });
		expect(window_).toHaveBeenCalledOnce();
		window.removeEventListener("keydown", window_);
	});

	it("sends its form once you typed in it, not on the Return that opened it", async () => {
		const send = vi.fn();
		open(
			<DialogForm onSubmit={send}>
				<input aria-label="Title" defaultValue="Fix the login" />
				<Button type="submit">Save</Button>
			</DialogForm>
		);
		await waitFor(() => expect(screen.getByRole("textbox")).toHaveFocus());
		press("Enter");
		expect(send).not.toHaveBeenCalled();
		press("s");
		press("Enter", { repeat: true });
		expect(send).not.toHaveBeenCalled();
		press("Enter");
		expect(send).toHaveBeenCalledOnce();
	});

	it("sends a careful form only on Command and Return, or from its button", () => {
		const send = vi.fn();
		render(
			<Dialog open onOpenChange={() => {}}>
				<DialogForm careful onSubmit={send}>
					<input aria-label="Agents" />
					<Checkbox aria-label="Always" />
					<input aria-label="Days" />
					<Button type="submit">Allow</Button>
				</DialogForm>
			</Dialog>
		);
		later();
		focusOn(screen.getByRole("textbox", { name: "Agents" }));
		later();
		press("Enter");
		expect(screen.getByRole("textbox", { name: "Days" })).toHaveFocus();
		press("Enter");
		focusOn(screen.getByRole("checkbox", { name: "Always" }));
		press("Enter");
		expect(send).not.toHaveBeenCalled();
		press("Enter", { metaKey: true });
		expect(send).toHaveBeenCalledOnce();
		focusOn(screen.getByRole("button", { name: "Allow" }));
		press("Enter");
		expect(send).toHaveBeenCalledTimes(2);
	});
});

describe("a button", () => {
	it("sends no form unless it says so", () => {
		render(<Button>Copy</Button>);
		expect(screen.getByRole("button")).toHaveAttribute("type", "button");
	});

	// A text size reads as a color to the class merger unless it knows its name.
	it("keeps both its text size and its color", () => {
		const look = buttonLook({ tone: "primary", size: "md" }).split(" ");
		expect(look).toContain("text-control-md");
		expect(look).toContain("text-primary-foreground");
	});
});
