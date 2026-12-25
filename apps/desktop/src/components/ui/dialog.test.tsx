// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Button, buttonLook } from "./button";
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
