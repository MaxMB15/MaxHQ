// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { landing } from "./landing";

const at = (text: string, spoken: string): string => {
	const [before = "", after = ""] = text.split("|");
	return before + landing(before, after, spoken) + after;
};

describe("dictated text lands in what's there", () => {
	it("goes in as it is where a sentence starts", () => {
		expect(at("|", "Fix the sidebar.")).toBe("Fix the sidebar.");
		expect(at("Done.|", "The next one.")).toBe("Done. The next one.");
		expect(at("Done. |", "The next one.")).toBe("Done. The next one.");
		expect(at("First line\n|", "The next one.")).toBe("First line\nThe next one.");
		expect(at("- |", "The next one.")).toBe("- The next one.");
		expect(at("Steps:|", "The first.")).toBe("Steps: The first.");
	});

	it("joins the middle of a sentence without its capital and period", () => {
		expect(at("Look at| before you start", "The logs.")).toBe(
			"Look at the logs before you start"
		);
		expect(at("Look at |.", "The logs.")).toBe("Look at the logs.");
		expect(at("Look at |, then stop", "The logs.")).toBe("Look at the logs, then stop");
		expect(at("Look at |", "The logs.")).toBe("Look at the logs.");
	});

	it("keeps the capital of a name, and of I", () => {
		expect(at("Ask |", "Claude to look.")).toBe("Ask Claude to look.");
		expect(at("Then |", "I'll look.")).toBe("Then I'll look.");
		expect(at("Open |", "README and check.")).toBe("Open README and check.");
		expect(at("Schau auf |", "Fenster und Tür.")).toBe("Schau auf Fenster und Tür.");
	});

	it("adds no space where the text before it joins on", () => {
		expect(at("(|)", "The old one.")).toBe("(the old one)");
		expect(at("src/|", "main")).toBe("src/main");
		expect(at("@|", "composer")).toBe("@composer");
	});

	it("keeps clear of a pill", () => {
		expect(at("\u{fffc}|\u{fffc}", "and")).toBe("\u{fffc} and \u{fffc}");
	});

	it("keeps an ellipsis and a question mark", () => {
		expect(at("Well |then", "Wait...")).toBe("Well Wait... then");
		expect(at("|then", "Really?")).toBe("Really? then");
	});

	it("lands nothing when nobody spoke", () => {
		expect(landing("a", "b", "  ")).toBe("");
	});
});
