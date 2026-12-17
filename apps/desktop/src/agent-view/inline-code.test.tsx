// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type ReactNode, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { panesOf } from "@/layout/panes";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import { clearFileChecks } from "@maxhq/shared/agent-view/file-checks";
import type { DataSource } from "@maxhq/shared/data/source";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { rangeMarkdown, renderedHtml } from "./copy-markdown";
import { CommandsFor } from "./inline-command";
import { Markdown } from "./markdown";
import { LinkFolder } from "./markdown-link";
import { readRowText } from "./selection";

const FILES = ["src/main.rs", "docs/plan.md", "README.md", "./run.sh old.md"];

const row: RowContext = {
	agent: "a1",
	vendor: "claude",
	timeline: createTimelineStore(),
	readOnly: false,
	remote: false,
	answer: async () => ({ status: "ok", data: { status: "done" } }),
	subAgentsShown: false,
	toggleSubAgents: () => {},
};

const checkFiles = vi.fn<DataSource["checkFiles"]>();

beforeEach(() => {
	vi.useFakeTimers();
	checkFiles.mockImplementation(async (_agent, paths) =>
		paths.filter((path) => FILES.includes(path))
	);
});
afterEach(() => {
	cleanup();
	clearFileChecks();
	checkFiles.mockReset();
	vi.useRealTimers();
});

const grabbed: { services: Services | null } = { services: null };
const Grab = () => {
	const services = useServices();
	useEffect(() => {
		grabbed.services = services;
	});
	return null;
};

const tree = (children: ReactNode) => (
	<ServicesProvider source={{ ...mockSource({ tick: false }), checkFiles }}>
		<Grab />
		{children}
	</ServicesProvider>
);

const show = (children: ReactNode) =>
	render(tree(<RowProvider value={row}>{children}</RowProvider>));

/** Lets the rows ask and the device answer. */
const answered = () => act(() => vi.advanceTimersByTimeAsync(200));

const links = () => screen.queryAllByRole("link").map((link) => link.textContent);

describe("a path in inline code", () => {
	it("opens the file in the viewer, at its line, once the device has it", async () => {
		show(<Markdown text="It's in `src/main.rs:12`, see `README.md`." />);
		expect(links()).toEqual([]);
		await answered();
		expect(checkFiles).toHaveBeenCalledWith("a1", ["src/main.rs", "README.md"]);
		expect(links()).toEqual(["src/main.rs:12", "README.md"]);
		const link = screen.getByText("src/main.rs:12");
		expect(link.title).toBe("Open src/main.rs at line 12");
		const open = vi.spyOn(panesOf(grabbed.services!), "openFile").mockImplementation(() => {});
		fireEvent.click(link);
		expect(open).toHaveBeenLastCalledWith("a1", "src/main.rs", { line: 12 });
		fireEvent.click(screen.getByText("README.md"));
		expect(open).toHaveBeenLastCalledWith("a1", "README.md", {});
	});

	it("stays plain for a branch, a repo, a command and a file that isn't there", async () => {
		show(
			<Markdown text="On `feat/login` in `owner/repo`, `pnpm test src/main.rs` and/or `src/gone.rs`." />
		);
		await answered();
		expect(checkFiles).toHaveBeenCalledWith("a1", ["src/gone.rs"]);
		expect(links()).toEqual([]);
	});

	it("waits for a message that's still streaming in", async () => {
		const text = "It's in `src/main.rs`.";
		const shown = show(<Markdown text={text} streaming />);
		await answered();
		expect(checkFiles).not.toHaveBeenCalled();
		const code = screen.getByText("src/main.rs");
		shown.rerender(
			tree(
				<RowProvider value={row}>
					<Markdown text={text} />
				</RowProvider>
			)
		);
		await answered();
		expect(links()).toEqual(["src/main.rs"]);
		expect(screen.getByText("src/main.rs").parentElement).toBe(code);
	});

	it("asks nothing where there's no agent, and in your own message or a file", async () => {
		render(tree(<Markdown text="`src/main.rs`" />));
		show(<Markdown text="`src/main.rs`" written={{ draw: () => null, plain: () => "" }} />);
		show(
			<LinkFolder value="/srv/app/docs">
				<Markdown text="`src/main.rs`" />
			</LinkFolder>
		);
		await answered();
		expect(checkFiles).not.toHaveBeenCalled();
	});

	it("leaves a link and a code block as they are", async () => {
		show(
			<Markdown
				text={
					"[`src/main.rs`](https://example.com)\n\n```\nsrc/main.rs\n```\n\n`docs/plan.md`"
				}
			/>
		);
		await answered();
		expect(links()).toEqual(["src/main.rs", "docs/plan.md"]);
		expect(screen.getAllByRole("link")[0]!.getAttribute("href")).toBe("https://example.com");
	});

	it("copies as the code it is", async () => {
		const { container } = show(<Markdown text="It's in `src/main.rs:12` now." />);
		const root = container.querySelector('[data-find="markdown"]')!;
		const before = renderedHtml(root);
		const words = root.textContent;
		await answered();
		expect(links()).toHaveLength(1);
		expect(renderedHtml(root)).toBe(before);
		expect(root.textContent).toBe(words);
	});

	it("opens nothing for a click that ends a selection", async () => {
		show(<Markdown text="It's in `src/main.rs`." />);
		await answered();
		const open = vi.spyOn(panesOf(grabbed.services!), "openFile").mockImplementation(() => {});
		const link = screen.getByText("src/main.rs");
		window.getSelection()!.selectAllChildren(link);
		fireEvent.click(link);
		expect(open).not.toHaveBeenCalled();
	});
});

const commands = () => screen.queryAllByRole("button").map((command) => command.textContent);

describe("a command in inline code", () => {
	const TEXT =
		"Run `pnpm test`, not `make`, in `src/main.rs`.\n\n- [`pnpm dev`](https://a.example)";

	it("gives way to a file, which takes the one Tab stop from it", async () => {
		show(
			<CommandsFor value="a1">
				<Markdown text="`./run.sh old.md`, then `git status` or `pnpm test`" />
			</CommandsFor>
		);
		expect(commands()).toEqual(["./run.sh old.md", "git status", "pnpm test"]);
		await answered();
		expect(links()).toEqual(["./run.sh old.md"]);
		expect(commands()).toEqual(["git status", "pnpm test"]);
		expect(screen.getAllByRole("button").map((command) => command.tabIndex)).toEqual([0, -1]);
	});

	it("stays plain in a link, and where nothing runs it", () => {
		show(<Markdown text={TEXT} />);
		expect(commands()).toEqual([]);
		show(
			<CommandsFor value="a1">
				<Markdown text={TEXT} />
			</CommandsFor>
		);
		expect(commands()).toEqual(["pnpm test"]);
	});

	it("copies and reads as the code it is", () => {
		const plain = show(<Markdown text={TEXT} />).container;
		const offered = show(
			<CommandsFor value="a1">
				<Markdown text={TEXT} />
			</CommandsFor>
		).container;
		const root = (container: HTMLElement) => container.querySelector('[data-find="markdown"]')!;
		expect(root(offered).textContent).toBe(root(plain).textContent);
		expect(renderedHtml(root(offered))).toBe(renderedHtml(root(plain)));
		expect(readRowText(offered).text).toBe(readRowText(plain).text);
		const range = document.createRange();
		range.selectNodeContents(root(offered));
		expect(rangeMarkdown(range, root(offered))).toContain("Run `pnpm test`, not `make`");
	});
});
