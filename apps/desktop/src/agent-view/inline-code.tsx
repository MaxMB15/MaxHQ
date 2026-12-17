// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Inline code in Markdown. Code that names a file opens it in the viewer, at
// its line, once the agent's device has said the file is there. It stays
// code all the same: the link sits inside it, so it copies, quotes and
// finds as the code it is, and a dotted line is all that sets it apart.
// Code that's a command offers to run it, see inline-command.tsx, unless
// it names a file.

import { createContext, type ReactNode, use } from "react";

import { type CodeFiles, NO_FILES } from "@maxhq/shared/agent-view/code-files";
import { useRowIfAny } from "@maxhq/shared/agent-view/context";
import { inlineCommand } from "@maxhq/shared/terminal/inline-command";

import { CommandsFor, InlineCommand } from "./inline-command";
import { FileAnchor } from "./markdown-link";

/** The files this message names in inline code that are there. */
export const FilesThere = createContext<CodeFiles>(NO_FILES);

/** Set inside a link, which already opens what it names. */
export const InLink = createContext(false);

/** Inline code, whose file opens when the message's device has it, or whose command runs. */
export const InlineCode = ({ children }: { children?: ReactNode }) => {
	const files = use(FilesThere);
	const linked = use(InLink);
	const row = useRowIfAny();
	const runner = use(CommandsFor);
	const code = !linked && typeof children === "string" ? children : "";
	const file = files.get(code.trim());
	const command = runner && !file ? inlineCommand(code) : null;
	return (
		<code className="rounded-[4px] border border-track bg-secondary px-[5px] py-px font-mono text-[11.5px] text-terminal">
			{file && row ? (
				<FileAnchor
					agent={row.agent}
					path={file.path}
					line={file.line ?? null}
					// Pressing on a link drags it, where code starts a selection.
					draggable={false}
					className="underline decoration-muted-foreground/60 decoration-dotted underline-offset-[3px] hover:text-primary hover:decoration-current hover:decoration-solid"
				>
					{children}
				</FileAnchor>
			) : runner && command ? (
				<InlineCommand agent={runner} command={command}>
					{children}
				</InlineCommand>
			) : (
				children
			)}
		</code>
	);
};
