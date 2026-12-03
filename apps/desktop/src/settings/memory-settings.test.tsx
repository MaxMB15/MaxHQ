// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { LINGER_KEY, setLinger } from "./linger-prefs";
import { MemorySettingsSection } from "./memory-settings";

afterEach(() => {
	act(() => setLinger(10));
	localStorage.clear();
});

const choose = async (picker: HTMLElement, label: string) => {
	fireEvent.click(picker);
	const found = (await screen.findAllByRole("option")).find((o) => o.textContent === label)!;
	fireEvent.pointerDown(found, { pointerType: "mouse" });
	fireEvent.click(found);
};

describe("the Memory card", () => {
	it("starts on 10 minutes, says what a view loses, and saves a pick or Never", async () => {
		render(<MemorySettingsSection />);
		const card = within(screen.getByRole("region", { name: "Memory" }));
		expect(card.getByText(/loads again when you come back/)).toBeInTheDocument();
		const picker = card.getByRole("combobox", {
			name: "Unload hidden conversations after, 10 minutes",
		});

		await choose(picker, "2 minutes");
		expect(localStorage.getItem(LINGER_KEY)).toBe("2");
		await choose(
			card.getByRole("combobox", { name: "Unload hidden conversations after, 2 minutes" }),
			"Never"
		);
		expect(localStorage.getItem(LINGER_KEY)).toBe("0");
		expect(
			card.getByRole("combobox", { name: "Unload hidden conversations after, Never" })
		).toBeInTheDocument();
	});
});
