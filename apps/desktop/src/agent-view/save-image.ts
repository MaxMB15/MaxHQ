// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Saving and copying a picture the app already shows, from the bytes the
// page has: a data URL's own, or the media cache's. Save keeps the
// picture's name and format. Copy puts it on the clipboard as PNG, the one
// format every app takes there, so another format is drawn into a canvas
// first.

import { t } from "@maxhq/shared/i18n";

import {
	dataUrlBytes,
	pictureFileName,
	pictureFormat,
} from "@maxhq/shared/agent-view/save-picture";
import { saveImage } from "@/native";
import { readBytes } from "@/viewer/load";

const PNG = "image/png";

// The cache says how long a file it sends in parts is, so no size is needed.
const bytesAt = async (url: string): Promise<Uint8Array<ArrayBuffer>> =>
	dataUrlBytes(url) ?? new Uint8Array(await readBytes(url, 0));

/**
 * Asks where to save the picture at `url`, called `name`, and saves it
 * there. Resolves false when you cancel.
 */
export const saveImageFrom = async (url: string, name: string): Promise<boolean> => {
	const bytes = await bytesAt(url);
	return (await saveImage(bytes, pictureFileName(name, pictureFormat(url, name)))) !== null;
};

// Draws a picture into a canvas and reads it back as PNG.
const redrawn = async (picture: Blob): Promise<Blob> => {
	const url = URL.createObjectURL(picture);
	try {
		const image = new Image();
		image.src = url;
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = image.naturalWidth;
		canvas.height = image.naturalHeight;
		canvas.getContext("2d")?.drawImage(image, 0, 0);
		return await new Promise<Blob>((resolve, reject) =>
			canvas.toBlob(
				(png) =>
					png ? resolve(png) : reject(new Error(t("The picture couldn't be drawn."))),
				PNG
			)
		);
	} finally {
		URL.revokeObjectURL(url);
	}
};

const pngAt = async (url: string, name: string): Promise<Blob> => {
	const { type } = pictureFormat(url, name);
	const picture = new Blob([await bytesAt(url)], { type });
	return type === PNG ? picture : redrawn(picture);
};

/**
 * Puts the picture at `url`, called `name`, on the clipboard. Call it
 * during the click: the clipboard only takes a write then, so the write
 * starts at once with the picture still to come.
 */
export const copyImageFrom = (url: string, name: string): Promise<void> =>
	navigator.clipboard.write([new ClipboardItem({ [PNG]: pngAt(url, name) })]);
