// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { focusOn, press, stopClock } from "@/test/keys";
import { AUTO_DEFAULT_QUESTION } from "@maxhq/shared/settings/auto-mode";
import { NOW } from "@maxhq/shared/test/build";

import { type Answer, ConfirmHost, type Question, requestAnswer } from "./confirm";

const DELETE: Question = {
	title: "Delete web-1?",
	detail: "The container and everything in it go.",
	action: "Delete",
};
const DISCARD: Question = {
	title: "web-1 has 3 commits that aren't pushed.",
	detail: "Deleting now throws that work away for good.",
	action: "Discard and delete",
};

/** Every kind of question the window asks. */
const KINDS: Record<string, Question> = {
	"a question": DELETE,
	"a question with another way": { ...DELETE, alternative: "Stop now" },
	"a question with a box": { ...DELETE, box: { label: "Its worktree too", detail: "" } },
	"a question with a link": { ...DELETE, link: "https://example.com" },
	"a question with a list": { ...DELETE, lines: { label: "Keys", items: ["a"], note: "" } },
	"a question with two answers": AUTO_DEFAULT_QUESTION,
};

let later: ReturnType<typeof stopClock>;
beforeEach(() => {
	later = stopClock();
});
afterEach(() => void vi.restoreAllMocks());

const show = () => {
	let services: Services | undefined;
	const Grab = () => {
		services = useServices();
		return null;
	};
	render(
		<ServicesProvider source={mockSource({ now: () => NOW, tick: false })}>
			<Grab />
			<input aria-label="Filter" />
			<ConfirmHost />
		</ServicesProvider>
	);
	/** Asks, and hears the answer once there's one. */
	return (question: Question) => {
		const answered = vi.fn<(answer: Answer) => void>();
		act(() => void requestAnswer(services!, question).then(answered));
		return answered;
	};
};

const asked = (question: Question) => screen.findByRole("alertdialog", { name: question.title });
const settle = () => act(async () => {});

describe.each(Object.entries(KINDS))("%s", (_, question) => {
	it("isn't answered by the Return that opened it, a second one or a held one", async () => {
		const ask = show();
		const answered = ask(question);
		const dialog = await asked(question);
		await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
		press("Enter");
		press(" ");
		later();
		press("Enter", { repeat: true });
		press("Escape", { repeat: true });
		await settle();
		expect(answered).not.toHaveBeenCalled();
	});

	it("starts where Return says neither yes nor anything else that changes something", async () => {
		const ask = show();
		const answered = ask(question);
		const dialog = await asked(question);
		await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
		later();
		press("Enter");
		await settle();
		if (question.other === undefined) expect(answered).toHaveBeenCalledWith(null);
		else expect(answered).not.toHaveBeenCalled();
	});
});

describe("a question asked while another is open", () => {
	it("waits its turn, and never answers the first", async () => {
		const ask = show();
		const second = ask({ ...DELETE, title: "Delete web-2?" });
		await screen.findByRole("alertdialog", { name: "Delete web-2?" });
		const refused = ask(DISCARD);
		await settle();
		expect(second).not.toHaveBeenCalled();
		expect(screen.getByRole("alertdialog", { name: "Delete web-2?" })).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Delete" }));
		await waitFor(() => expect(second).toHaveBeenCalledWith("action"));
		expect(refused).not.toHaveBeenCalled();
	});

	it("comes as a new dialog a moment later, on Cancel, out of reach of a double click", async () => {
		const ask = show();
		ask(DELETE);
		const red = await screen.findByRole("button", { name: "Delete" });
		focusOn(red);
		const refused = ask(DISCARD);
		fireEvent.click(red);
		await waitFor(() => expect(red).not.toBeInTheDocument());
		expect(screen.queryByText(DISCARD.title)).toBeNull();
		later();
		await asked(DISCARD);
		await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
		expect(refused).not.toHaveBeenCalled();
	});

	it("gives the one a refusal asks right away that moment too", async () => {
		const ask = show();
		const first = ask(DELETE);
		fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
		await waitFor(() => expect(first).toHaveBeenCalledWith("action"));
		ask(DISCARD);
		await settle();
		expect(screen.queryByText(DISCARD.title)).toBeNull();
		later();
		expect(await asked(DISCARD)).toBeInTheDocument();
	});
});

describe("a question that comes while you type", () => {
	it("waits until you stop, so it doesn't take the rest", async () => {
		const ask = show();
		const field = screen.getByRole("textbox", { name: "Filter" });
		focusOn(field);
		press("w");
		ask(DISCARD);
		await settle();
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(field).toHaveFocus();
		later(1_000);
		expect(await asked(DISCARD)).toBeInTheDocument();
	});

	it("comes at once on the Return that ends what you typed", async () => {
		const ask = show();
		focusOn(screen.getByRole("textbox", { name: "Filter" }));
		press("w");
		press("Enter");
		ask(AUTO_DEFAULT_QUESTION);
		expect(
			screen.getByRole("alertdialog", { name: AUTO_DEFAULT_QUESTION.title })
		).toBeInTheDocument();
	});
});

it("answers no to every question left when the window goes", async () => {
	const ask = show();
	const answers = [ask(DELETE), ask(DISCARD)];
	cleanup();
	await settle();
	for (const answered of answers) expect(answered).toHaveBeenCalledWith(null);
});
