// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ConfirmButton, Row, Section, StatusNote } from "./controls";

describe("a settings row", () => {
	it("lets what it shows be selected, but not its name", () => {
		render(
			<Section title="Network access">
				<Row title="Addresses for phones" sub="192.168.1.30, devbox.example.net">
					<StatusNote note={{ text: "Port 7466 is in use.", error: true }} />
				</Row>
			</Section>
		);
		expect(screen.getByText("192.168.1.30, devbox.example.net")).toHaveClass("selectable");
		expect(screen.getByRole("status")).toHaveClass("selectable");
		expect(screen.getByText("Addresses for phones").closest(".selectable")).toBeNull();
		expect(screen.getByRole("heading", { name: "Network access" })).not.toHaveClass(
			"selectable"
		);
	});

	it("says a save went through under its control, and why one failed under its words", () => {
		const row = (note: { text: string; error: boolean }) => (
			<Row title="Port" sub="The port phones use." note={note}>
				<input aria-label="Port" />
			</Row>
		);
		const { rerender } = render(row({ text: "Saved", error: false }));
		// It takes no room of its own, so the row keeps its height.
		expect(screen.getByRole("status")).toHaveClass("absolute");
		rerender(row({ text: "99999 isn't a port.", error: true }));
		expect(screen.getAllByRole("status")).toHaveLength(1);
		expect(screen.getByRole("status").previousSibling).toHaveTextContent(
			"The port phones use."
		);
	});
});

describe("a button that asks once more", () => {
	const show = () => {
		const onConfirm = vi.fn();
		const behind = vi.fn();
		render(
			<div onKeyDown={behind}>
				<ConfirmButton
					label="Revoke"
					question="Revoke this key?"
					confirm="Revoke"
					onConfirm={onConfirm}
				/>
			</div>
		);
		fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
		return { onConfirm, behind };
	};

	it("waits on Keep, and Esc puts it back without reaching the window behind", () => {
		const { onConfirm, behind } = show();
		expect(screen.getByText("Revoke this key?")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Keep" })).toHaveFocus();
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		expect(screen.queryByText("Revoke this key?")).toBeNull();
		expect(screen.getByRole("button", { name: "Revoke" })).toHaveFocus();
		expect(behind).not.toHaveBeenCalled();
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it("does it on the second button", () => {
		const { onConfirm } = show();
		fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
		expect(onConfirm).toHaveBeenCalledOnce();
		expect(screen.queryByText("Revoke this key?")).toBeNull();
	});
});
