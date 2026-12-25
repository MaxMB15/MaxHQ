// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import type { DiffComments } from "@/agent-view/diff-view";
import { finderFor } from "@/agent-view/find/registry";
import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import type { ChangedFile, ChangesAsk, ChangesRead } from "@maxhq/shared/bindings";
import { patchRows } from "@maxhq/shared/changes/comments";
import { readMockChanges } from "@maxhq/shared/data/mock-changes";
import { OPENROUTER_AGENT } from "@maxhq/shared/data/mock-local-models";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

import { ChangesPaneFor } from "./changes-pane";
import { pathIn } from "./file-list";
import { COMMENTS_KEY, TRUST_KEY } from "./state";

// The highlighted diff needs workers and a page with a layout. This one
// shows its patch, with its lines in a shadow root as the real one has them,
// picks lines 14 and 15 on a click and draws each note.
const drawLines = (patch: string) => (host: HTMLElement | null) => {
	if (!host || host.shadowRoot) return;
	const lines = patchRows(patch).flatMap((row, i) => {
		const number = row.new ?? row.old;
		if (number === null) return [];
		const sign = { "+": "change-addition", "-": "change-deletion" }[row.text[0]!] ?? "context";
		const line = document.createElement("div");
		Object.assign(line.dataset, { line: number, lineType: sign, lineIndex: `${i},${i}` });
		line.textContent = row.text.slice(1);
		return [line];
	});
	const code = document.createElement("code");
	code.dataset.code = "";
	code.append(...lines);
	host.attachShadow({ mode: "open" }).append(code);
};
vi.mock("@/agent-view/pierre-diff", () => ({
	default: ({ patch, comments }: { patch: string; comments?: DiffComments }) => (
		<div>
			<pre>{patch}</pre>
			{createElement("diffs-container", { ref: drawLines(patch) })}
			{comments ? <p>takes comments</p> : null}
			<button
				type="button"
				onClick={() =>
					comments?.onSelect({ side: "new", line: 15 }, { side: "new", line: 14 })
				}
			>
				Pick lines
			</button>
			{comments?.notes.map(({ key }) => (
				<div key={key}>{comments.renderNote(key)}</div>
			))}
		</div>
	),
}));

const AGENT = OPENROUTER_AGENT;
type Read = (ask: ChangesAsk) => ChangesRead | null | Promise<ChangesRead | null>;

const sourceWith = (read: Read) => {
	const readChanges = vi.fn<DataSource["readChanges"]>(async (_agent, ask) => read(ask));
	const source: DataSource = { ...mockSource({ now: () => NOW, tick: false }), readChanges };
	return { source, readChanges };
};

const show = (read: Read = readMockChanges, agent = AGENT) => {
	const made = sourceWith(read);
	const view = render(
		<ServicesProvider source={made.source}>
			<ChangesPaneFor agent={agent} shown />
		</ServicesProvider>
	);
	return { ...made, ...view };
};

const file = (path: string, over: Partial<ChangedFile> = {}): ChangedFile => ({
	path,
	from: null,
	status: "modified",
	additions: 1,
	deletions: 1,
	binary: false,
	untracked: false,
	conflict: false,
	stamp: "s1",
	...over,
});

const listing =
	(files: ChangedFile[], patch: (path: string) => string | null = () => null): Read =>
	(ask) => {
		const read = readMockChanges({ ...ask, part: { kind: "files" } });
		if (read.kind !== "files") return read;
		if (ask.part.kind === "patches")
			return {
				kind: "patches",
				patches: ask.part.paths.map(({ path }) => {
					const text = patch(path);
					return { path, patch: text, missing: text === null ? "same" : null };
				}),
			};
		return {
			kind: "files",
			changes: { ...read.changes, files, files_total: files.length },
		};
	};

const section = (path: string) => screen.findByRole("region", { name: path });

beforeEach(() => {
	localStorage.clear();
	vi.stubGlobal("Worker", class {});
	// jsdom has no layout: the list is 800 tall, and each row 100.
	vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("reviewing in the Changes pane", () => {
	it("finds in the diffs with the find shortcut, and goes to a file that's folded", async () => {
		show();
		const changed = await section("src/cache.rs");
		await waitFor(() => expect(changed).toHaveTextContent("if entry.at.elapsed()"));
		const header = within(changed).getByRole("button", { expanded: true });
		fireEvent.click(header);
		expect(header).toHaveAttribute("aria-expanded", "false");

		act(() => finderFor(document.body, document.body)?.());
		const field = await screen.findByRole("textbox", { name: "Find in changes" });
		fireEvent.change(field, { target: { value: "elapsed" } });
		await screen.findByText("1 of 1");
		await waitFor(() => expect(header).toHaveAttribute("aria-expanded", "true"));
		fireEvent.change(field, { target: { value: "nothing like it" } });
		await screen.findByText("No matches");
	});

	it("marks a file as viewed with V, folds it, and counts it at the top", async () => {
		show();
		const changed = await section("src/cache.rs");
		const header = within(changed).getByRole("button", { expanded: true });
		fireEvent.keyDown(header, { key: "v" });
		expect(header).toHaveAttribute("aria-expanded", "false");
		expect(
			within(changed).getByRole("button", { name: "Viewed src/cache.rs" })
		).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByText("1 of 5 viewed")).toBeInTheDocument();
		fireEvent.keyDown(header, { key: "v" });
		expect(header).toHaveAttribute("aria-expanded", "true");
		expect(screen.queryByText(/viewed$/)).toBeNull();
	});

	it("goes from a file into its lines, comments on them and comes back", async () => {
		show();
		const changed = await section("src/cache.rs");
		await waitFor(() => expect(changed).toHaveTextContent("if entry.at.elapsed()"));
		const header = within(changed).getByRole("button", { expanded: true });
		header.focus();
		fireEvent.keyDown(header, { key: "ArrowRight" });
		const lines = within(changed).getByRole("group", { name: "Lines of src/cache.rs" });
		expect(lines).toHaveFocus();
		// It starts on the first change, and no line is a stop for Tab.
		expect(screen.getByText(/^Line 14, removed: let entry/)).toBeInTheDocument();
		expect(lines).toHaveAttribute("tabindex", "-1");
		fireEvent.keyDown(lines, { key: "j" });
		fireEvent.keyDown(lines, { key: "ArrowDown", shiftKey: true });
		expect(screen.getByText(/^Line 14, added: let entry/)).toBeInTheDocument();
		fireEvent.keyDown(lines, { key: "c" });
		const box = await within(changed).findByRole("textbox", {
			name: "Comment on line 14",
		});
		await waitFor(() => expect(box).toHaveFocus());
		fireEvent.change(box, { target: { value: "Why twice?" } });
		fireEvent.keyDown(box, { key: "Enter", metaKey: true });
		await waitFor(() => expect(lines).toHaveFocus());
		expect(within(changed).getByText("Why twice?")).toBeInTheDocument();
		fireEvent.keyDown(lines, { key: "Escape" });
		expect(header).toHaveFocus();
	});

	it("shows one commit, whose lines take no comments", async () => {
		const { readChanges } = show();
		fireEvent.click(await screen.findByRole("button", { name: "Show one commit" }));
		fireEvent.click(
			await screen.findByRole("menuitemradio", { name: /Draw from the kept answer/ })
		);
		const only = await section("src/usage/meter.rs");
		await waitFor(() => expect(only).toHaveTextContent("only the poll asks"));
		expect(readChanges.mock.lastCall?.[1].of).toMatchObject({ kind: "commit" });
		expect(screen.getByText("Only commit 9f1c2d7a")).toBeInTheDocument();
		expect(within(only).queryByText(/takes comments/)).toBeNull();
	});

	it("offers neither one commit nor whitespace on a device that can't leave it out", async () => {
		show((ask) => {
			const read = readMockChanges(ask);
			if (read.kind !== "files") return read;
			return { kind: "files", changes: { ...read.changes, commits: undefined } };
		});
		await section("src/cache.rs");
		expect(screen.queryByRole("button", { name: "Show one commit" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Hide whitespace changes" })).toBeNull();
	});

	it("leaves whitespace out of the patches, and remembers it", async () => {
		const { readChanges, unmount } = show();
		fireEvent.click(await screen.findByRole("button", { name: "Hide whitespace changes" }));
		await waitFor(() => expect(readChanges.mock.lastCall?.[1].ignore_space).toBe(true));
		unmount();
		show();
		expect(
			await screen.findByRole("button", { name: "Hide whitespace changes" })
		).toHaveAttribute("aria-pressed", "true");
	});
});

describe("the Changes pane", () => {
	it("names the branch, what it's compared with, how much changed and where it stands", async () => {
		show();
		expect(await screen.findByText("usage-cache")).toBeInTheDocument();
		expect(screen.getByText("Compared with the last commit")).toBeInTheDocument();
		expect(screen.getByText("5 files")).toBeInTheDocument();
		expect(screen.getByText("1 commit ahead of origin/usage-cache")).toBeInTheDocument();
	});

	it("lists each file with how it changed, where it was and its diff", async () => {
		show();
		const moved = await section("docs/usage.md");
		expect(moved).toHaveTextContent("Renamed");
		expect(moved).toHaveTextContent("moved from docs/meter.md");
		const changed = await section("src/cache.rs");
		await waitFor(() => expect(changed).toHaveTextContent("if entry.at.elapsed()"));
		expect(await section("assets/meter.png")).toHaveTextContent(
			"This file isn't text, so it has no diff."
		);
		// A file that's gone has nothing to open, only a path to copy.
		const gone = await section("src/usage/legacy.rs");
		expect(within(gone).queryByRole("button", { name: /^Show / })).toBeNull();
		expect(within(gone).getByRole("button", { name: "Copy path" })).toBeInTheDocument();
	});

	it("says why a file has no diff, and marks a conflict", async () => {
		const missing: Record<string, "too_long" | "same"> = { "a.ts": "too_long", "b.ts": "same" };
		const files = [file("a.ts"), file("b.ts"), file("c.ts", { conflict: true })];
		const list = listing(files, () => "@@ -1,1 +1,1 @@\n-a\n+b");
		show(async (ask) => {
			const read = await list(ask);
			if (read?.kind !== "patches") return read;
			return {
				kind: "patches",
				patches: read.patches.map((one) =>
					missing[one.path] ? { ...one, patch: null, missing: missing[one.path]! } : one
				),
			};
		});
		const long = await section("a.ts");
		await waitFor(() =>
			expect(long).toHaveTextContent("This file's diff is too long to show.")
		);
		expect(await section("b.ts")).toHaveTextContent("This file no longer differs.");
		expect(await section("c.ts")).toHaveTextContent("Conflict");
	});

	it("draws a long diff only once you ask", async () => {
		const lines = Array.from({ length: 1_200 }, (_, i) => `+line ${i}`).join("\n");
		show(listing([file("big.ts", { additions: 1_200 })], () => `@@ -0,0 +1,1200 @@\n${lines}`));
		const big = await section("big.ts");
		const button = await within(big).findByRole("button", { name: /^Show all 1,201 lines/ });
		expect(big).not.toHaveTextContent("line 7");
		fireEvent.click(button);
		await waitFor(() => expect(big).toHaveTextContent("line 7"));
	});

	it("compares with the branch, and with another one you pick", async () => {
		const { readChanges } = show();
		fireEvent.click(await screen.findByRole("button", { name: "Branch" }));
		expect(await screen.findByText("Compared with origin/main")).toBeInTheDocument();
		expect(await section("src/usage/meter.rs")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Compare with origin/main" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: "origin/dev" }));
		expect(await screen.findByText("Compared with origin/dev")).toBeInTheDocument();
		expect(readChanges.mock.lastCall?.[1].of).toEqual({ kind: "branch", base: "origin/dev" });
	});

	it("folds a file, keeps the fold through a refresh, and goes between files with the arrows", async () => {
		const { readChanges } = show();
		const first = await section("assets/meter.png");
		const header = within(first).getByRole("button", { name: /^Added/ });
		header.focus();
		fireEvent.keyDown(header, { key: "ArrowDown" });
		await waitFor(() =>
			expect(document.activeElement).toHaveAttribute("data-file-header", "docs/usage.md")
		);
		fireEvent.click(document.activeElement!);
		expect(document.activeElement).toHaveAttribute("aria-expanded", "false");
		const asks = readChanges.mock.calls.length;
		await new Promise((done) => setTimeout(done, 120));
		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		await waitFor(() => expect(readChanges.mock.calls.length).toBeGreaterThan(asks));
		expect(document.activeElement).toHaveAttribute("aria-expanded", "false");
		fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
		await waitFor(() => expect(header).toHaveFocus());
	});

	it("draws and asks for only the files near the view among 2,000", async () => {
		const files = Array.from({ length: 2_000 }, (_, i) => file(`src/file-${i}.ts`));
		const { readChanges } = show(listing(files, () => "@@ -1,1 +1,1 @@\n-a\n+b"));
		expect(await screen.findByText("2,000 files")).toBeInTheDocument();
		await section("src/file-0.ts");
		expect(document.querySelectorAll("section[aria-label^='src/file-']").length).toBeLessThan(
			60
		);
		await waitFor(() =>
			expect(readChanges.mock.calls.some(([, ask]) => ask.part.kind === "patches")).toBe(true)
		);
		for (const [, { part }] of readChanges.mock.calls)
			if (part.kind === "patches") expect(part.paths.length).toBeLessThanOrEqual(50);
	});

	it("names a file on a Windows device the way that device does", () => {
		expect(pathIn("C:\\code\\app", "src/a.ts")).toBe("C:\\code\\app\\src\\a.ts");
		expect(pathIn("/home/me/app", "src/a.ts")).toBe("/home/me/app/src/a.ts");
	});
});

describe("when there's nothing to list", () => {
	it("says everything is committed", async () => {
		show(listing([]));
		expect(await screen.findByText("Everything is committed.")).toBeInTheDocument();
	});

	it("says there's no checkout, and that a device is too old", async () => {
		const { unmount } = show(() => ({ kind: "no_checkout" }));
		expect(
			await screen.findByText("This agent's folder isn't in a git checkout.")
		).toBeInTheDocument();
		unmount();
		show(() => null);
		expect(
			await screen.findByText(/^Showing changes needs a newer maxd on /)
		).toBeInTheDocument();
	});

	it("says why a read failed, and reads again when you ask", async () => {
		let fails = true;
		show((ask) => {
			if (fails) throw new Error("Couldn't read what changed: git took too long");
			return readMockChanges(ask);
		});
		expect(
			await screen.findByText("Couldn't read what changed: git took too long")
		).toBeInTheDocument();
		fails = false;
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByText("5 files")).toBeInTheDocument();
	});

	it("lists a repository's settings and reads only once you agree, then remembers", async () => {
		const setting = "filter.lfs.clean = git-lfs clean -- %f";
		const read: Read = (ask) =>
			ask.trusted === "t1"
				? readMockChanges(ask)
				: { kind: "needs_trust", settings: [setting], token: "t1" };
		const { unmount } = show(read);
		expect(await screen.findByText(setting)).toBeInTheDocument();
		expect(screen.queryByText("5 files")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Show the changes" }));
		expect(await screen.findByText("5 files")).toBeInTheDocument();
		expect(Object.values(JSON.parse(localStorage.getItem(TRUST_KEY)!))).toEqual(["t1"]);
		unmount();
		const { readChanges } = show(read);
		expect(await screen.findByText("5 files")).toBeInTheDocument();
		expect(readChanges.mock.calls[0]![1].trusted).toBe("t1");
	});
});

describe("comments on lines", () => {
	const write = async (text: string) => {
		const cache = await section("src/cache.rs");
		fireEvent.click(await within(cache).findByRole("button", { name: "Pick lines" }));
		fireEvent.change(
			await screen.findByRole("textbox", { name: "Comment on lines 14 to 15" }),
			{
				target: { value: text },
			}
		);
		return cache;
	};

	it("sit under their lines and gather at the bottom until you remove them", async () => {
		show();
		const cache = await write("Use retain");
		fireEvent.click(within(cache).getByRole("button", { name: "Comment" }));
		expect(within(cache).getByText("Use retain")).toBeInTheDocument();
		const bar = screen.getByRole("region", { name: "Comments for the agent" });
		fireEvent.click(within(bar).getByRole("button", { name: "1 comment" }));
		expect(within(bar).getByText("src/cache.rs, lines 14 to 15")).toBeInTheDocument();
		fireEvent.click(within(bar).getByRole("button", { name: "Remove" }));
		expect(screen.queryByRole("region", { name: "Comments for the agent" })).toBeNull();
	});

	it("say when their lines changed, and keep what you were writing", async () => {
		let stamp = "s1";
		const patch = "@@ -14,2 +14,2 @@\n-a\n-b\n+c\n+d";
		show((ask) => listing([file("src/cache.rs", { stamp })], () => patch)(ask));
		const cache = await write("First");
		fireEvent.click(within(cache).getByRole("button", { name: "Comment" }));
		await write("Second, half wri");
		stamp = "s2";
		await new Promise((done) => setTimeout(done, 120));
		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		const bar = screen.getByRole("region", { name: "Comments for the agent" });
		await waitFor(() =>
			expect(within(bar).getByRole("textbox")).toHaveValue("Second, half wri")
		);
		fireEvent.click(within(bar).getByRole("button", { name: "1 comment" }));
		expect(
			within(bar).getByText("These lines changed since you wrote this.")
		).toBeInTheDocument();
	});

	it("come back half written after a restart, and leave the focus where you type by then", async () => {
		const { unmount } = show();
		await write("Half a tho");
		unmount();
		const composer = document.body.appendChild(document.createElement("input"));
		composer.focus();
		show();
		const box = await screen.findByRole("textbox", { name: "Comment on lines 14 to 15" });
		expect(box).toHaveValue("Half a tho");
		await act(() => new Promise((done) => requestAnimationFrame(() => done(undefined))));
		expect(composer).toHaveFocus();
		composer.remove();
	});

	it("drop with Esc and stay with Command-Return", async () => {
		show();
		await write("Never mind");
		fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
		expect(screen.queryByRole("textbox")).toBeNull();
		await write("Keep me");
		fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", metaKey: true });
		expect(localStorage.getItem(COMMENTS_KEY)).toContain("Keep me");
	});

	it("have nowhere to go for an agent in a terminal", async () => {
		show(readMockChanges, "agent-usage-popover");
		await write("Hello");
		fireEvent.click(screen.getByRole("button", { name: "Comment" }));
		expect(
			screen.getByText("This agent is in a terminal, so it takes no messages here.")
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Add to message" })).toBeNull();
	});
});

describe("in the app", () => {
	const start = async () => {
		const { source, readChanges } = sourceWith(readMockChanges);
		const sendInput = vi.spyOn(source, "sendInput");
		render(
			<FixedNow value={NOW}>
				<App source={source} ui={createUiStore()} />
			</FixedNow>
		);
		const agents = screen.getByRole("navigation", { name: "Agents" });
		fireEvent.click(
			await within(agents).findByRole("option", { name: /Document the sync API/ })
		);
		return { readChanges, sendInput };
	};

	it("opens from the header's count, and puts the comments in the agent's message", async () => {
		const { readChanges, sendInput } = await start();
		const chip = await screen.findByRole("button", { name: "Show what changed in 5 files" });
		expect(chip).toHaveAttribute("title", expect.stringContaining(keyHint(SHORTCUTS.changes)));
		// Only the agent you opened was read.
		expect(new Set(readChanges.mock.calls.map(([agent]) => agent)).size).toBe(1);
		fireEvent.click(chip);
		const cache = await section("src/cache.rs");
		fireEvent.click(await within(cache).findByRole("button", { name: "Pick lines" }));
		fireEvent.change(await screen.findByRole("textbox", { name: /^Comment on/ }), {
			target: { value: "Use retain" },
		});
		fireEvent.click(within(cache).getByRole("button", { name: "Comment" }));
		fireEvent.click(screen.getByRole("button", { name: "Add to message" }));
		await waitFor(() => {
			const box = document.querySelector("[data-agent-pane] .composer-editor");
			expect(box).toHaveTextContent("1 comment on cache.rs");
		});
		expect(sendInput).not.toHaveBeenCalled();
		expect(localStorage.getItem(COMMENTS_KEY)).not.toContain("Use retain");
	});

	it("opens with its shortcut and from More", async () => {
		await start();
		await screen.findByRole("button", { name: "Show what changed in 5 files" });
		act(() => {
			fireEvent.keyDown(window, {
				key: "e",
				code: "KeyE",
				shiftKey: true,
				metaKey: keyHint(SHORTCUTS.find).startsWith("⌘"),
				ctrlKey: !keyHint(SHORTCUTS.find).startsWith("⌘"),
			});
		});
		expect(await section("src/cache.rs")).toBeInTheDocument();
	});
});
