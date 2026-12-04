// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { endsAtLine } from "@maxhq/shared/agent-access/time-limit";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";

import { TimeLimitDialog } from "./time-limit-dialog";

afterEach(cleanup);

const show = (what: string | null = "iOS Simulator on Mac") => {
	const onConfirm = vi.fn<(minutes: number) => void>();
	const onOpenChange = vi.fn<(open: boolean) => void>();
	render(
		<FixedNow value={NOW}>
			<TimeLimitDialog open onOpenChange={onOpenChange} what={what} onConfirm={onConfirm} />
		</FixedNow>
	);
	const dialog = within(screen.getByRole("dialog", { name: "Time limit" }));
	return { dialog, onConfirm, onOpenChange };
};

type Scope = ReturnType<typeof within>;

const picks = (dialog: Scope) =>
	within(dialog.getByRole("group", { name: "Quick picks" }))
		.getAllByRole("button")
		.map((b) => [b.textContent, b.getAttribute("aria-pressed")]);

const type = (dialog: Scope, hours: string, minutes: string) => {
	fireEvent.change(dialog.getByLabelText("Hours"), { target: { value: hours } });
	fireEvent.change(dialog.getByLabelText("Minutes"), { target: { value: minutes } });
};

describe("the time limit dialog", () => {
	it("starts on 1 h, with when it ends and a button that says so", () => {
		const { dialog } = show();
		expect(
			dialog.getByText("iOS Simulator on Mac. It asks you again once the time is up.")
		).toBeInTheDocument();
		expect(picks(dialog)).toEqual([
			["15 min", "false"],
			["1 h", "true"],
			["4 h", "false"],
			["1 day", "false"],
		]);
		expect(dialog.getByLabelText("Hours")).toHaveValue("1");
		expect(dialog.getByLabelText("Minutes")).toHaveValue("0");
		expect(dialog.getByText(endsAtLine(60, NOW))).toBeInTheDocument();
		expect(dialog.getByRole("button", { name: "Allow for 1 h" })).toBeEnabled();
	});

	it("follows a quick pick or the fields in its button and end line", () => {
		const { dialog, onConfirm } = show();
		fireEvent.click(dialog.getByRole("button", { name: "15 min" }));
		expect(picks(dialog).map(([, on]) => on)).toEqual(["true", "false", "false", "false"]);
		expect(dialog.getByLabelText("Hours")).toHaveValue("0");
		expect(dialog.getByLabelText("Minutes")).toHaveValue("15");
		expect(dialog.getByText(endsAtLine(15, NOW))).toBeInTheDocument();

		type(dialog, "2", "30");
		expect(picks(dialog).map(([, on]) => on)).toEqual(["false", "false", "false", "false"]);
		expect(dialog.getByText(endsAtLine(150, NOW))).toBeInTheDocument();
		fireEvent.click(dialog.getByRole("button", { name: "Allow for 2 h 30 min" }));
		expect(onConfirm).toHaveBeenCalledWith(150);
	});

	it("says when the time is out of bounds and won't confirm it", () => {
		const { dialog, onConfirm } = show();
		type(dialog, "0", "0");
		expect(dialog.getByRole("alert")).toHaveTextContent(
			"Pick a time from 1 minute to 30 days."
		);
		expect(dialog.queryByText(/^Ends at /)).toBeNull();
		const allow = dialog.getByRole("button", { name: "Allow" });
		expect(allow).toBeDisabled();
		fireEvent.click(allow);
		expect(onConfirm).not.toHaveBeenCalled();

		type(dialog, "721", "0");
		expect(dialog.getByRole("alert")).toHaveTextContent(
			"Pick a time from 1 minute to 30 days."
		);
		type(dialog, "720", "0");
		expect(dialog.queryByRole("alert")).toBeNull();
		expect(dialog.getByRole("button", { name: "Allow for 30 days" })).toBeEnabled();

		type(dialog, "1.5", "0");
		expect(dialog.getByRole("alert")).toHaveTextContent("Use whole numbers.");
	});

	it("closes on Cancel without confirming", () => {
		const { dialog, onConfirm, onOpenChange } = show(null);
		expect(dialog.getByText("It asks you again once the time is up.")).toBeInTheDocument();
		fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
		expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
		expect(onConfirm).not.toHaveBeenCalled();
	});
});
