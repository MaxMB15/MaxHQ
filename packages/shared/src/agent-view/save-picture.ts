// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The file a picture saves as: its own name, ending in the extension of the
// format its bytes are in. The format comes from the URL the bytes are at
// where it says, as a data URL's type or a media cache file's extension
// does, else from the name, else PNG. Both apps save pictures this way.

import { fileNameText, NOT_IN_NAMES } from "../lib/file-name";
import { extensionOf } from "./viewer-files";

/** A picture format: its media type and the extension a file of it gets. */
export type PictureFormat = { readonly type: string; readonly extension: string };

const format = (type: string, extension: string): PictureFormat => ({ type, extension });

const PNG = format("image/png", "png");
const JPEG = format("image/jpeg", "jpg");
const TIFF = format("image/tiff", "tiff");
const ICON = format("image/x-icon", "ico");

const FORMATS: readonly PictureFormat[] = [
	PNG,
	JPEG,
	TIFF,
	ICON,
	format("image/gif", "gif"),
	format("image/webp", "webp"),
	format("image/avif", "avif"),
	format("image/heic", "heic"),
	format("image/heif", "heif"),
	format("image/bmp", "bmp"),
	format("image/svg+xml", "svg"),
];

// Other names for the same formats.
const BY_EXTENSION: ReadonlyMap<string, PictureFormat> = new Map([
	...FORMATS.map((each) => [each.extension, each] as const),
	["jpeg", JPEG],
	["tif", TIFF],
]);
const BY_TYPE: ReadonlyMap<string, PictureFormat> = new Map([
	...FORMATS.map((each) => [each.type, each] as const),
	["image/jpg", JPEG],
	["image/vnd.microsoft.icon", ICON],
]);

/** The format of the picture at `url`, called `name`. */
export const pictureFormat = (url: string, name: string): PictureFormat => {
	const data = /^data:([^;,]*)[;,]/i.exec(url);
	const said = data
		? BY_TYPE.get((data[1] ?? "").trim().toLowerCase())
		: BY_EXTENSION.get(extensionOf(url.replace(/[?#].*$/s, "")));
	return said ?? BY_EXTENSION.get(extensionOf(name)) ?? PNG;
};

// The most characters of the name kept before the extension.
const LONGEST = 100;

/**
 * The file name a picture called `name` saves under in `format`. A name
 * ending in another picture format's extension gets this one's instead, and
 * any other name gets it added.
 */
export const pictureFileName = (name: string, format: PictureFormat): string => {
	const clean = name.replace(NOT_IN_NAMES, " ").trim();
	const own = BY_EXTENSION.get(extensionOf(clean));
	const dot = clean.lastIndexOf(".");
	const stem = (own ? clean.slice(0, dot) : clean).replace(/[.\s]+$/, "");
	const short = fileNameText(stem, LONGEST) || "image";
	return `${short}.${own?.type === format.type ? clean.slice(dot + 1) : format.extension}`;
};

// A string of byte-sized characters as those bytes.
const bytesOf = (binary: string): Uint8Array<ArrayBuffer> =>
	Uint8Array.from(binary, (char) => char.charCodeAt(0));

/** The bytes a data URL holds, or null when `url` isn't one or they can't be read. */
export const dataUrlBytes = (url: string): Uint8Array<ArrayBuffer> | null => {
	const data = /^data:([^,]*),(.*)$/is.exec(url);
	if (!data) return null;
	const [, meta = "", body = ""] = data;
	try {
		if (/;base64$/i.test(meta)) return bytesOf(atob(body.replace(/\s+/g, "")));
		// Each %XX is one byte, and any other character its UTF-8. The
		// package's globals leave out TextEncoder.
		return bytesOf(unescape(body.replace(/[\u0080-\uffff]+/g, encodeURIComponent)));
	} catch {
		return null;
	}
};
