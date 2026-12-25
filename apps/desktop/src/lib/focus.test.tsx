// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { ConfirmButton } from "@/settings/controls";

import { useFocusHandOff } from "./focus";

describe("a button that asks once more", () => {
	it("puts focus on Keep, so a second Return keeps, and gives it back", () => {
		const confirm = vi.fn();
		render(
			<ConfirmButton
				label="Revoke"
				question="Revoke it?"
				confirm="Yes, revoke"
				onConfirm={confirm}
			/>
		);
		const revoke = screen.getByRole("button", { name: "Revoke" });
		act(() => revoke.focus());
		fireEvent.click(revoke);
		const keep = screen.getByRole("button", { name: "Keep" });
		expect(keep).toHaveFocus();
		fireEvent.click(keep);
		expect(screen.getByRole("button", { name: "Revoke" })).toHaveFocus();
		expect(confirm).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
		fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));
		expect(confirm).toHaveBeenCalledOnce();
		expect(screen.getByRole("button", { name: "Revoke" })).toHaveFocus();
	});

	it("takes no focus as it first shows", () => {
		render(
			<ConfirmButton label="Revoke" question="" confirm="Yes" onConfirm={() => undefined} />
		);
		expect(document.body).toHaveFocus();
	});
});

describe("a part that goes with the focus in it", () => {
	const Part = () => {
		const part = useRef<HTMLElement>(null);
		useFocusHandOff(part);
		return (
			<section ref={part}>
				<input aria-label="Message" />
			</section>
		);
	};
	const Pane = () => {
		const [open, setOpen] = useState(true);
		return (
			<div className="dv-content-container" tabIndex={-1} data-testid="pane">
				{open ? <Part /> : null}
				<button onMouseDown={() => setOpen(false)}>Commit</button>
				<input aria-label="Other" />
			</div>
		);
	};
	const close = () => fireEvent.mouseDown(screen.getByRole("button", { name: "Commit" }));

	it("leaves it to the pane around it", async () => {
		render(<Pane />);
		act(() => screen.getByLabelText("Message").focus());
		close();
		await waitFor(() => expect(screen.getByTestId("pane")).toHaveFocus());
	});

	it("leaves focus that's somewhere else alone", async () => {
		render(<Pane />);
		const other = screen.getByLabelText("Other");
		act(() => other.focus());
		close();
		await new Promise((done) => setTimeout(done, 5));
		expect(other).toHaveFocus();
	});
});
