// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Markdown for replies and plans. The text splits into top-level blocks and
// each block renders on its own, so a reply streaming in only renders its
// last block again. A fence named `mermaid` draws its diagram, `$` and `$$`
// and a fence named `math` draw math, and a quote that starts with `[!NOTE]`
// is a callout. Raw HTML in a reply shows only what an allowlist keeps, such
// as `<details>` and `<kbd>`. An image shows the picture or video it names on
// the agent's device, through the media cache, and one on the web shows as a
// link to open in the browser. Inline code that names a file that's there
// opens it, and inline code that's a command offers to run it, see
// inline-code.tsx. A fence named `html visual` draws its page
// as a visual once the fence has closed. A message you wrote also has its
// line breaks, its raw HTML as text, and its pills in place. A selection in
// any but yours copies as the Markdown it shows, see copy-markdown.ts, so
// the elements keep a heading's level, a link's target and a picture's
// source for it. A copy as raw text takes the blocks it covers as they
// were written, so the element keeps its text and marks where each block
// starts, see raw-clipboard/markdown.ts.

import {
	type ClipboardEvent,
	createContext,
	Fragment,
	memo,
	type ReactNode,
	use,
	useCallback,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
} from "react";
import ReactMarkdown, {
	type Components,
	defaultUrlTransform,
	type ExtraProps,
	type UrlTransform,
} from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { PluggableList } from "unified";

import { useServicesIfAny } from "@/app/services";
import { useRowIfAny } from "@maxhq/shared/agent-view/context";
import { useCodeFiles } from "@maxhq/shared/agent-view/file-checks";
import { guardDollars, splitBlocks } from "@maxhq/shared/agent-view/markdown";
import { ErrorBoundary } from "@/components/error-boundary";
import { cn } from "@/lib/utils";
import { BLOCK_MARK, keepMarkdownSource } from "@/raw-clipboard/markdown";
import { VisualCard } from "@/visuals/visual-card";
import { VisualStreaming } from "@/visuals/visual-streaming";

import { AlertTitle, alertEdge } from "./alert";
import { CodeBlock } from "./code-block";
import { copiedMarkdown, copyableUrl } from "./copy-markdown";
import { Diagram } from "./diagram";
import { FilesThere, InlineCode, InLink } from "./inline-code";
import { CommandsFor, setCommandStop } from "./inline-command";
import { LinkFolder, MarkdownLink } from "./markdown-link";
import {
	htmlSchema,
	remarkAlerts,
	remarkLiteralTags,
	remarkPlainDollars,
	remarkVisualFences,
} from "./markdown-plugins";
import { MarkdownMedia } from "./markdown-media";
import { MathView } from "./math";
import { PictureSet } from "./picture-set";
import { type PiecePlain, remarkWritten } from "./written";

// Just enough of a syntax tree node to read a code block's text and language.
type TreeNode = {
	readonly type: string;
	readonly value?: string;
	readonly tagName?: string;
	readonly properties?: {
		readonly className?: unknown;
		readonly dataVisual?: unknown;
		readonly dataOpen?: unknown;
	};
	readonly children?: readonly TreeNode[];
};

const textOf = (node: TreeNode): string =>
	node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");

const fenceLanguage = (node: TreeNode | undefined): string | null => {
	const names = node?.properties?.className;
	if (!Array.isArray(names)) return null;
	const name = names.find((n): n is string => typeof n === "string" && n.startsWith("language-"));
	return name ? name.slice("language-".length) : null;
};

const isMath = (className: string | undefined): boolean =>
	className?.split(" ").includes("language-math") ?? false;

// What an element keeps of the props react-markdown hands it, which also
// carry the tree node they came from.
const attributes = <T extends { node?: unknown }>(props: T) => {
	const kept: { node?: unknown } = { ...props };
	delete kept.node;
	return kept as Omit<T, "node">;
};

// Whether the block is the last of a message still streaming in.
const Live = createContext(false);

// The same component for a block whether it's live or not, so a visual
// keeps its frame as its message finishes.
const Pre = ({ node }: ExtraProps) => {
	const live = use(Live);
	const block = node as unknown as TreeNode | undefined;
	const code = block?.children?.find((child) => child.tagName === "code");
	// A `<pre>` in raw HTML can hold its text with no `<code>`.
	const held = code ?? block;
	const text = held ? textOf(held) : "";
	const lang = fenceLanguage(code);
	const name = lang?.toLowerCase();
	const visual = code?.properties?.dataVisual;
	if (typeof visual === "string") {
		const html = text.replace(/\n$/, "");
		if (code?.properties?.dataOpen === undefined)
			return <VisualCard className="my-1" html={html} title={visual} />;
		if (live) return <VisualStreaming className="my-1" html={html} title={visual} />;
	}
	if (name === "mermaid") return <Diagram className="my-1" source={text} live={live} />;
	if (name === "math" && !live) return <MathView source={text} display />;
	return <CodeBlock className="my-1" code={text} lang={lang} live={live} />;
};

const LOOK: Components = {
	pre: Pre,
	code: ({ children, className }) =>
		isMath(className) ? (
			<MathView source={String(children)} />
		) : (
			<InlineCode>{children}</InlineCode>
		),
	// A web link opens in the browser, a file link in the viewer, a link to
	// a view of the app opens it, and one within the message, as to a
	// footnote, moves to it there.
	a: ({ href, children, ...props }) => (
		<MarkdownLink {...attributes(props)} data-href={copyableUrl(href)} href={href}>
			<InLink value>{children}</InLink>
		</MarkdownLink>
	),
	// Find leaves a picture out, and the text on either side runs on.
	img: ({ src, alt }) => (
		<span
			data-find-skip
			data-src={typeof src === "string" ? copyableUrl(src, true) : undefined}
			data-alt={alt}
			className="contents"
		>
			<MarkdownMedia src={typeof src === "string" ? src : undefined} alt={alt} />
		</span>
	),
	p: ({ children }) => <p>{children}</p>,
	ul: ({ children, className }) => (
		<ul
			className={cn(
				"flex flex-col gap-1",
				className?.includes("contains-task-list") ? "list-none pl-1" : "list-disc pl-5"
			)}
		>
			{children}
		</ul>
	),
	// A list that starts at 3 shows 3, and copies so.
	ol: ({ children, start }) => (
		<ol start={start} className="flex list-decimal flex-col gap-1 pl-5">
			{children}
		</ol>
	),
	li: ({ children, id }) => (
		<li id={id} className="pl-0.5 marker:text-muted-foreground">
			{children}
		</li>
	),
	// Each shows smaller than it's written, and keeps its level for a copy.
	h1: ({ children }) => (
		<h3 data-depth={1} className="text-[15px] font-semibold text-foreground-strong">
			{children}
		</h3>
	),
	// The footnotes' own heading is for a reader, as find and quotes take it.
	h2: ({ children, className }) =>
		className === "sr-only" ? (
			<h3 className="sr-only">{children}</h3>
		) : (
			<h3 data-depth={2} className="text-[14px] font-semibold text-foreground-strong">
				{children}
			</h3>
		),
	h3: ({ children }) => (
		<h4 data-depth={3} className="text-[13.5px] font-semibold text-foreground-strong">
			{children}
		</h4>
	),
	h4: ({ children }) => (
		<h5 data-depth={4} className="text-[13px] font-semibold text-foreground-strong">
			{children}
		</h5>
	),
	h5: ({ children }) => (
		<h6 data-depth={5} className="text-[13px] font-medium text-foreground-strong">
			{children}
		</h6>
	),
	h6: ({ children }) => (
		<h6 data-depth={6} className="text-[12.5px] font-medium text-muted-foreground">
			{children}
		</h6>
	),
	blockquote: ({ node, children }) => {
		const kind = node?.properties.dataAlert;
		return typeof kind === "string" ? (
			<blockquote
				data-alert={kind}
				className={cn("flex flex-col gap-1 border-l-2 pl-3", alertEdge(kind))}
			>
				{children}
			</blockquote>
		) : (
			<blockquote className="border-l-2 border-track pl-3 text-muted-foreground">
				{children}
			</blockquote>
		);
	},
	div: ({ node, children, ...rest }) => {
		const kind = node?.properties.dataAlertTitle;
		return typeof kind === "string" ? (
			<AlertTitle kind={kind}>{children}</AlertTitle>
		) : (
			<div {...rest}>{children}</div>
		);
	},
	section: ({ children, className, ...props }) => (
		<section
			{...attributes(props)}
			className={cn(
				className?.includes("footnotes") &&
					"border-t border-row-divider pt-2 text-[12px] text-muted-foreground"
			)}
		>
			{children}
		</section>
	),
	details: ({ children, ...props }) => (
		<details
			{...attributes(props)}
			className="flex flex-col gap-1 rounded-md border border-border px-2.5 py-1.5"
		>
			{children}
		</details>
	),
	summary: ({ children }) => (
		<summary className="cursor-pointer font-medium text-foreground-strong">{children}</summary>
	),
	kbd: ({ children }) => (
		<kbd className="rounded-[4px] border border-input bg-secondary px-[5px] py-px font-mono text-[11px] text-terminal">
			{children}
		</kbd>
	),
	mark: ({ children }) => (
		<mark className="rounded-[3px] bg-status-busy/25 px-0.5 text-inherit">{children}</mark>
	),
	dt: ({ children }) => <dt className="font-semibold text-foreground-strong">{children}</dt>,
	dd: ({ children }) => <dd className="pl-4">{children}</dd>,
	hr: () => <hr className="border-row-divider" />,
	table: ({ children }) => (
		<div className="overflow-x-auto rounded-md border border-border">
			<table className="w-full border-collapse text-[12.5px]">{children}</table>
		</div>
	),
	th: ({ children, style }) => (
		<th
			style={style}
			className="border-b border-border bg-subpanel px-2.5 py-1.5 text-left font-semibold text-secondary-foreground"
		>
			{children}
		</th>
	),
	td: ({ children, style }) => (
		<td style={style} className="border-t border-row-divider px-2.5 py-1.5 align-top">
			{children}
		</td>
	),
	input: ({ checked }) => (
		<input
			type="checkbox"
			checked={checked}
			readOnly
			disabled
			className="mr-1.5 align-middle"
		/>
	),
};

/** The pills of a message you wrote, by the index of each one's mark in its text. */
export type Written = {
	readonly draw: (index: number) => ReactNode;
	readonly plain: PiecePlain;
};

// Through context, so a pill's clock doesn't parse the text again.
const DrawPiece = createContext<Written["draw"] | null>(null);

const Piece = ({ node }: ExtraProps) => {
	const draw = use(DrawPiece);
	const index = node?.properties.dataPiece;
	return draw && typeof index === "number" ? draw(index) : null;
};

const WRITTEN: Components = { ...LOOK, span: Piece };
const PLUGINS: PluggableList = [
	remarkGfm,
	remarkMath,
	remarkPlainDollars,
	remarkAlerts,
	remarkVisualFences,
];

// Whether a block may hold raw HTML, which parsing it again costs time to learn.
const MAY_HOLD_HTML = /<[a-zA-Z!/]/;

// Quotes nested deeper than anyone writes, which overflow the stack of the
// steps that walk the tree. The block shows as written, without a parse
// that would only fail.
const TOO_DEEP = /^(?:[ \t]*>){100}/m;

// An image's target goes to MarkdownMedia as written, which shows only what
// it can vouch for, such as a path or a data picture the default drops.
// A link's target goes to MarkdownLink as written too, since the default
// drops `file:` and `maxhq:` and reads `main.rs:12` as a scheme, and
// MarkdownLink opens only web, file, view and in-message links. Every other
// URL keeps the default's check.
const urlTransform: UrlTransform = (url, key, node) =>
	(node.tagName === "img" && key === "src") || (node.tagName === "a" && key === "href")
		? url
		: defaultUrlTransform(url);

const Block = memo(
	({
		source,
		look,
		live,
		plugins,
		ids,
		html,
	}: {
		source: string;
		look: Components;
		/** Set while the block is the last of a message still streaming in. */
		live: boolean;
		plugins: PluggableList;
		/** What starts each id this message's footnotes give an element. */
		ids: string;
		/** Whether raw HTML shows what the allowlist keeps, and otherwise none of it. */
		html: boolean;
	}) => {
		const raw = html && MAY_HOLD_HTML.test(source);
		const remarkPlugins = useMemo<PluggableList>(
			() => (raw ? [...plugins, remarkLiteralTags] : plugins),
			[raw, plugins]
		);
		const rehypePlugins = useMemo<PluggableList>(
			() => (raw ? [rehypeRaw, [rehypeSanitize, htmlSchema(ids)]] : []),
			[raw, ids]
		);
		const remarkRehypeOptions = useMemo(() => ({ clobberPrefix: ids }), [ids]);
		if (TOO_DEEP.test(source)) return <p className="whitespace-pre-wrap">{source}</p>;
		return (
			<Live value={live}>
				<ReactMarkdown
					remarkPlugins={remarkPlugins}
					rehypePlugins={rehypePlugins}
					remarkRehypeOptions={remarkRehypeOptions}
					components={look}
					urlTransform={urlTransform}
					skipHtml
				>
					{guardDollars(source)}
				</ReactMarkdown>
			</Live>
		);
	}
);
Block.displayName = "MarkdownBlock";

// A selection copies as Markdown and plain HTML, unless it runs past the
// text, which leaves the copy to the browser.
const copyMarkdown = (event: ClipboardEvent<HTMLDivElement>) => {
	const copy = copiedMarkdown(event.currentTarget);
	if (!copy) return;
	event.preventDefault();
	event.clipboardData.setData("text/plain", copy.markdown);
	event.clipboardData.setData("text/html", copy.html);
};

/** Markdown text, rendered block by block. */
export const Markdown = ({
	text,
	streaming = false,
	className,
	after,
	written,
}: {
	text: string;
	/** Set while the text still grows, so its last block skips highlighting. */
	streaming?: boolean;
	className?: string;
	/** Shown after the last block, such as a streaming caret. */
	after?: ReactNode;
	/** Set when the text is a message you wrote, with marks for its pills. */
	written?: Written;
}) => {
	const blocks = useMemo(() => splitBlocks(text), [text]);
	const plain = written?.plain;
	const plugins = useMemo<PluggableList>(
		() => (plain ? [...PLUGINS, [remarkWritten, plain]] : PLUGINS),
		[plain]
	);
	// A raw copy reads the text back from the element, see raw-clipboard.
	const root = useRef<HTMLDivElement>(null);
	const keep = useCallback(
		(element: HTMLDivElement | null) => {
			root.current = element;
			if (element) keepMarkdownSource(element, { text, blocks, plain });
		},
		[text, blocks, plain]
	);
	// A path in inline code opens its file once the message is whole and the
	// agent's device has said the file is there. Not in a message you wrote,
	// nor in a Markdown file, where a name may mean one beside that file.
	const services = useServicesIfAny();
	const row = useRowIfAny();
	const inFile = use(LinkFolder) !== "";
	const files = useCodeFiles(
		services?.source ?? null,
		row?.agent ?? null,
		streaming || written || inFile ? null : text
	);
	// After every draw, since a file the device turns out to have can take
	// the place of the first command.
	const commands = use(CommandsFor) !== null;
	useLayoutEffect(() => {
		if (commands && root.current) setCommandStop(root.current);
	});
	// Footnotes link by id, so each message's are its own.
	const ids = `md-${useId().replace(/[^a-zA-Z0-9]/g, "")}-`;
	return (
		<div
			ref={keep}
			// Every Markdown in a row is text find counts.
			data-find="markdown"
			// A message you wrote copies its pills its own way.
			onCopy={written ? undefined : copyMarkdown}
			className={cn(
				"flex min-w-0 flex-col gap-2 text-[13px] leading-[1.55] break-words text-foreground select-text",
				className
			)}
		>
			<PictureSet>
				<FilesThere value={files}>
					<DrawPiece value={written?.draw ?? null}>
						{blocks.map((source, i) => (
							// A block's place is its identity: earlier blocks never change while text streams in.
							<Fragment key={i}>
								{/* Where the block starts, for a raw copy. Hidden, it takes no room. */}
								<span hidden {...{ [BLOCK_MARK]: i }} />
								<ErrorBoundary
									part="Markdown block"
									fallback={<p className="whitespace-pre-wrap">{source}</p>}
									resetOn={source}
								>
									<Block
										source={source}
										look={written ? WRITTEN : LOOK}
										live={!written && streaming && i === blocks.length - 1}
										plugins={plugins}
										ids={ids}
										html={!written}
									/>
								</ErrorBoundary>
							</Fragment>
						))}
					</DrawPiece>
				</FilesThere>
			</PictureSet>
			{after}
		</div>
	);
};
