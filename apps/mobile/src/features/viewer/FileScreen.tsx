// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A file on an agent's device, read-only, as the desktop's file pane shows
// it: its name and path at the top, then the file. It comes through the
// media cache, up to the viewer's limit for its kind, and a larger one waits
// for Show anyway. What it draws as is in file.ts. More holds Copy path, and
// Share on iOS, where Save to Files is, or on Android both Share, which hands
// it to another app, and Save, which puts it in a folder you pick, as a
// visual's Save as .html does, with a toast once it's saved and a banner
// when it isn't. A PDF draws through PdfPage, a web view on
// iOS and the system's renderer on Android. A file the viewer hasn't
// fetched whole, such as one too large to show, downloads first.
// How far it has got shows in the note in the file's place, or under the
// file's name once the file itself shows, as after Show anyway, and Cancel
// is in the note or in More. A video plays in a web view of its own.

import { t, useI18n } from "@maxhq/shared/i18n";

import * as Clipboard from "expo-clipboard";
import { File, FileMode } from "expo-file-system";
import { type ComponentType, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Image, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BINARY_SNIFF, looksBinary, textLines } from "@maxhq/shared/agent-view/code-text";
import {
	cancelDownload,
	type DownloadState,
	downloadOf,
	startDownload,
	useDownload,
} from "@maxhq/shared/agent-view/downloads";
import { FULL_LIMIT, loadMedia, mediaLost, useMedia } from "@maxhq/shared/agent-view/media";
import { showAnywayBlocked } from "@maxhq/shared/agent-view/viewer-files";
import { nameOf, parentOf } from "@maxhq/shared/folders/path";
import type { AgentId } from "@maxhq/shared/bindings";
import { copyLabel, useCopyWith } from "@maxhq/shared/lib/copy";

import { urlOf } from "../../data/native-source";
import type { ScreenProps } from "../../navigation";
import { platform } from "../../platform";
import { saveAs, shareAs, sharesBesideSave } from "../../platform/save";
import { useServices, useView } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { choose } from "../../ui/choose";
import { Spinner } from "../../ui/Dot";
import { Header, IconButton } from "../../ui/Header";
import { More } from "../../ui/Icon";
import { WholeButton } from "../../ui/Picture";
import { MarkdownText } from "../../ui/MarkdownText";
import { notify, notifyError } from "../../ui/notice";
import { Zoomable } from "../../ui/Zoomable";
import { CodeLines } from "./CodeLines";
import {
	binaryNote,
	fileNote,
	headerSaveText,
	lookOf,
	mimeOf,
	noViewNote,
	phoneLimit,
	saveText,
} from "./file";
import { PdfPage, type FilePageProps } from "./PdfPage";
import { VideoPage } from "./VideoPage";

// The words of an error something threw.
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * How a file leaves the app: Save, which on iOS is the share sheet, or on
 * Android Share as well, to hand it to another app.
 */
type Way = "save" | "share";

/** The ways this phone offers, in the order they show. */
const WAYS: readonly Way[] = sharesBesideSave ? ["share", "save"] : ["save"];

/** What a way is called here. */
const wayLabel = (way: Way): string =>
	way === "share" || platform.savesByShare ? t("Share") : t("Save");

/**
 * Hands a copy of the file on: through the share sheet on iOS, and on
 * Android into a picked folder or to an app from the share sheet. A
 * download is `owned`, so it moves rather than copies, and none of it
 * stays behind.
 */
const saveFile = async (url: string, path: string, way: Way, owned = false): Promise<void> => {
	const name = nameOf(path);
	try {
		const what = { file: new File(url), owned };
		if (way === "share") await shareAs(name, mimeOf(path), what);
		else if (await saveAs(name, mimeOf(path), what)) notify(t("Saved"), { detail: name });
	} catch (error) {
		notifyError(t("Couldn't save {{what}}", { what: name }), said(error));
	}
};

/**
 * Save and Share for the file at `path`: from the viewer's copy at `url`
 * once it has the whole file, and through a download otherwise. A download
 * that ends after the screen closed waits for the next Save or Share.
 */
const useSave = (
	agent: AgentId,
	path: string,
	url: string | null
): {
	readonly download: DownloadState | null;
	readonly save: (way: Way) => Promise<void>;
	readonly cancel: () => void;
} => {
	const { source } = useServices();
	const download = useDownload(agent, path);
	const live = useRef(true);
	useEffect(() => {
		live.current = true;
		return () => {
			live.current = false;
		};
	}, []);
	const save = async (way: Way) => {
		if (url) return saveFile(url, path, way);
		const before = downloadOf(agent, path);
		if (before?.state === "downloading") return;
		if (before?.state !== "done" || !new File(urlOf(before.path)).exists)
			await startDownload(source, agent, path);
		const landed = downloadOf(agent, path);
		if (!live.current || landed === null || landed.state === "downloading") return;
		// Forgotten either way, since the file moves on and a failure says why now.
		cancelDownload(source, agent, path);
		if (landed.state === "failed") {
			notifyError(t("Couldn't save {{what}}", { what: nameOf(path) }), landed.reason);
			return;
		}
		await saveFile(urlOf(landed.path), path, way, true);
	};
	return { download, save, cancel: () => cancelDownload(source, agent, path) };
};

type Save = ReturnType<typeof useSave>;

/** Save, and Share on Android, for a file the viewer won't draw, or Cancel while its download is on its way. */
const SaveAction = ({ save }: { save: Save }) => {
	const { t } = useI18n();
	if (save.download?.state === "downloading")
		return <Button small label={t("Cancel")} onPress={save.cancel} />;
	return WAYS.map((way) => (
		<Button key={way} small label={wayLabel(way)} onPress={() => void save.save(way)} />
	));
};

/**
 * Reads a file in the cache as text, or gives null when it's binary: when a
 * zero byte comes in its first 8 KB, as the desktop tells.
 */
const readText = async (url: string, size: number): Promise<string | null> => {
	const file = new File(url);
	if (size > 0) {
		const handle = file.open(FileMode.ReadOnly);
		try {
			if (looksBinary(await handle.readBytes(Math.min(size, BINARY_SNIFF)))) return null;
		} finally {
			handle.close();
		}
	}
	return await file.text();
};

type Read =
	| { readonly url: string; readonly text: string | null }
	| { readonly url: string; readonly failure: string };

/** A file's text once it's read, null while it's read, and a way to read it again. */
const useText = (url: string, size: number): [Read | null, () => void] => {
	const [read, setRead] = useState<Read | null>(null);
	const [reads, setReads] = useState(0);
	useEffect(() => {
		let live = true;
		readText(url, size).then(
			(text) => live && setRead({ url, text }),
			(error: unknown) => live && setRead({ url, failure: said(error) })
		);
		return () => {
			live = false;
		};
	}, [url, size, reads]);
	return [read && read.url === url ? read : null, () => setReads((n) => n + 1)];
};

/** What shows in the file's place: why, with what you can do about it, and how far Save has got. */
const Note = ({
	text,
	busy = false,
	saving = null,
	children,
}: {
	text: string;
	busy?: boolean;
	saving?: string | null;
	children?: ReactNode;
}) => (
	<View
		accessibilityRole={busy ? "progressbar" : "alert"}
		accessibilityLiveRegion="polite"
		style={styles.note}
	>
		{busy ? <Spinner /> : null}
		<Text style={styles.noteText}>{text}</Text>
		{saving ? <Text style={styles.saving}>{saving}</Text> : null}
		{children ? <View style={styles.actions}>{children}</View> : null}
	</View>
);

// A file drawn as numbered lines, once its text is read.
const TextFile = ({
	path,
	url,
	size,
	line,
	ask,
}: {
	path: string;
	url: string;
	size: number;
	line: number | undefined;
	ask: object;
}) => {
	const { t } = useI18n();
	const [read, again] = useText(url, size);
	const text = read && "text" in read ? read.text : null;
	const lines = useMemo(() => (text === null ? null : textLines(text)), [text]);
	if (!read) return <Note busy text={t("Reading…")} />;
	if ("failure" in read)
		return (
			<Note
				text={t("Couldn't read {{name}}. {{reason}}", {
					name: nameOf(path),
					reason: read.failure,
				})}
			>
				<Button small label={t("Try again")} onPress={again} />
			</Note>
		);
	if (!lines) return <Note text={binaryNote(path)} />;
	return <CodeLines path={path} lines={lines} bytes={size} line={line} ask={ask} />;
};

// A Markdown file, drawn as a reply is.
const MarkdownFile = ({
	agent,
	path,
	url,
	size,
}: {
	agent: AgentId;
	path: string;
	url: string;
	size: number;
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const [read, again] = useText(url, size);
	if (!read) return <Note busy text={t("Reading…")} />;
	if ("failure" in read)
		return (
			<Note
				text={t("Couldn't read {{name}}. {{reason}}", {
					name: nameOf(path),
					reason: read.failure,
				})}
			>
				<Button small label={t("Try again")} onPress={again} />
			</Note>
		);
	if (read.text === null) return <Note text={binaryNote(path)} />;
	return (
		<ScrollView
			style={styles.fill}
			contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 24 }]}
		>
			<MarkdownText text={read.text} agent={agent} folder={parentOf(path) ?? ""} />
		</ScrollView>
	);
};

// A picture, filling the space under the header, where a pinch zooms it.
const ImageFile = ({ agent, path, url }: { agent: AgentId; path: string; url: string }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const [box, setBox] = useState<{ width: number; height: number } | null>(null);
	const name = nameOf(path);
	return (
		<WholeButton
			whole={{ kind: "url", url, name }}
			label={name}
			style={styles.fill}
			onLayout={(event) => {
				const { width, height } = event.nativeEvent.layout;
				setBox({ width, height });
			}}
		>
			{box ? (
				<Zoomable content={box} most={5}>
					<Image
						accessible
						accessibilityRole="image"
						accessibilityLabel={name}
						source={{ uri: url }}
						resizeMode="contain"
						onError={() =>
							void mediaLost(
								source,
								agent,
								path,
								t("Couldn't show {{name}}.", { name })
							)
						}
						style={box}
					/>
				</Zoomable>
			) : null}
		</WholeButton>
	);
};

// A PDF or a video, in the page that shows one, or a note in its place when it can't be shown.
const PageFile = ({
	path,
	url,
	page: Page,
}: {
	path: string;
	url: string;
	page: ComponentType<FilePageProps>;
}) => {
	const { t } = useI18n();
	const [failed, setFailed] = useState(false);
	const name = nameOf(path);
	if (failed) return <Note text={t("Couldn't show {{name}}.", { name })} />;
	return <Page url={url} name={name} onError={() => setFailed(true)} />;
};

/** What the screen shows below its header, as the file's fetch stands. */
const Body = ({
	agent,
	path,
	line,
	ask,
	save,
}: {
	agent: AgentId;
	path: string;
	line: number | undefined;
	ask: object;
	save: Save;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const media = useMedia(agent, path);
	const saving = saveText(save.download);
	// Show anyway asks for the whole file, as far as the app's cache takes.
	const [limit, setLimit] = useState(() => phoneLimit(path));
	useEffect(() => {
		void loadMedia(source, agent, path, limit);
	}, [source, agent, path, limit]);
	const blocked = useView((s) => showAnywayBlocked(s.view, agent));
	const note = fileNote(path, media, blocked);

	if (note || media?.state !== "ready") {
		switch (note?.kind) {
			case "large":
				return (
					<Note text={note.text} saving={saving}>
						{note.more ? (
							<Button
								small
								label={t("Show anyway")}
								onPress={() => setLimit(FULL_LIMIT)}
							/>
						) : null}
						<SaveAction save={save} />
					</Note>
				);
			case "failed":
				return (
					<Note text={note.text} saving={saving}>
						{note.again ? (
							<Button
								small
								label={t("Try again")}
								onPress={() => void loadMedia(source, agent, path, limit)}
							/>
						) : null}
					</Note>
				);
			default:
				return <Note busy text={note?.text ?? t("Reading…")} saving={saving} />;
		}
	}

	const { url, size } = media;
	switch (lookOf(path, platform.opensPdf)) {
		case "markdown":
			return <MarkdownFile key={url} agent={agent} path={path} url={url} size={size} />;
		case "text":
			return <TextFile key={url} path={path} url={url} size={size} line={line} ask={ask} />;
		case "image":
			return <ImageFile key={url} agent={agent} path={path} url={url} />;
		case "video":
			return <PageFile key={url} path={path} url={url} page={VideoPage} />;
		case "pdf":
			return <PageFile key={url} path={path} url={url} page={PdfPage} />;
		case "none":
			return (
				<Note text={noViewNote(path, size, platform.opensPdf)} saving={saving}>
					<SaveAction save={save} />
				</Note>
			);
	}
};

/** A file on an agent's device, read-only, at a line when one's asked for. */
export const FileScreen = ({ navigation, route }: ScreenProps<"File">) => {
	const { t } = useI18n();
	const { params } = route;
	const { agent, path } = params;
	const name = nameOf(path);
	const media = useMedia(agent, path);
	const url = media?.state === "ready" ? media.url : null;
	const save = useSave(agent, path, url);
	const [copied, copy] = useCopyWith(Clipboard.setStringAsync);
	const more = () =>
		choose(name, [
			{ label: t("Copy path"), pick: () => copy(path) },
			...(save.download?.state === "downloading"
				? [{ label: t("Cancel downloading {{name}}", { name }), pick: save.cancel }]
				: WAYS.map((way) => ({ label: wayLabel(way), pick: () => void save.save(way) }))),
		]);
	return (
		<View style={styles.screen}>
			<Header
				title={name}
				subtitle={
					<Text
						accessibilityLiveRegion="polite"
						numberOfLines={1}
						ellipsizeMode="head"
						style={styles.path}
					>
						{copyLabel(
							copied,
							headerSaveText(path, media, save.download, platform.opensPdf) ?? path
						)}
					</Text>
				}
				back={{ label: t("Back"), onPress: () => navigation.goBack() }}
				right={
					<IconButton label={t("More")} onPress={more}>
						<More />
					</IconButton>
				}
			/>
			<Body agent={agent} path={path} line={params.line} ask={params} save={save} />
		</View>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	fill: { flex: 1 },
	path: { color: color.mutedForeground, fontSize: size.meta },
	page: { paddingHorizontal: 16, paddingTop: 12 },
	note: {
		flex: 1,
		alignItems: "center",
		justifyContent: "center",
		gap: 12,
		paddingHorizontal: 32,
	},
	noteText: {
		color: color.mutedForeground,
		fontSize: size.small,
		textAlign: "center",
	},
	saving: { color: color.mutedForeground, fontSize: size.meta, fontVariant: ["tabular-nums"] },
	actions: { flexDirection: "row", gap: 8 },
});
