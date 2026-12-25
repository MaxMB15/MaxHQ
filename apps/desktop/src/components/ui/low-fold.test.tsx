// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LowFold } from "./low-fold";

describe("LowFold", () => {
	it("holds what it counts, hidden in a low pane until you open it", () => {
		render(
			<LowFold label="Automations" count={2}>
				<p>Check the release checklist</p>
			</LowFold>
		);
		const held = screen.getByText("Check the release checklist").parentElement!;
		expect(held.className).toContain("low:hidden");
		fireEvent.click(screen.getByRole("button", { name: "Automations 2" }));
		expect(held.className).not.toContain("low:hidden");
	});
});
