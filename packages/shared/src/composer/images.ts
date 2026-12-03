// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether an agent sees an image you attach or gets only its file path,
// what the composer says when it gets the path, and what a picture's card
// says when maxd changed it so agents can take it.

import { t } from "../i18n";

import type { Account, ModelChoice, PictureFit } from "../bindings";
import { modelWithoutImages } from "../agent-view/controls";
import { imagesNote, takesImages } from "../settings/acp-agents";

/**
 * What the composer says under an attached image the agent gets by its
 * path only, or null when it sees the image. That's when its CLI takes no
 * images, or its model `model`, from `choices`, can't read them.
 */
export const imageNote = (
	account: Account | undefined,
	model: string | null,
	choices: readonly ModelChoice[]
): string | null => {
	if (account && !takesImages(account)) return imagesNote(account.label);
	const name = modelWithoutImages(model, choices);
	return name === null
		? null
		: t("{{name}} can't see images. The agent gets the file path instead.", { name: name });
};

/**
 * What a staged picture's card says maxd did to it so agents can take it,
 * such as "Converted from HEIC", or null when it goes as it came.
 */
export const fittedNote = (fitted: PictureFit | null | undefined): string | null => {
	if (!fitted) return null;
	const { from, long_edge } = fitted;
	// A pixel size reads "2000 px", never grouped as a count would be.
	const edge = long_edge ? String(long_edge) : null;
	if (from && edge)
		return t("Converted from {{format}} and resized to {{size}} px", {
			format: from,
			size: edge,
		});
	if (from) return t("Converted from {{format}}", { format: from });
	if (edge) return t("Resized to {{size}} px", { size: edge });
	return t("Compressed to fit");
};

/** The first bytes of each picture format `pictureMime` knows. Null matches any byte. */
const SIGNATURES: readonly (readonly [string, readonly (number | null)[]])[] = [
	["image/png", [0x89, 0x50, 0x4e, 0x47]],
	["image/jpeg", [0xff, 0xd8, 0xff]],
	["image/gif", [0x47, 0x49, 0x46, 0x38]],
	// RIFF, the size, then WEBP.
	["image/webp", [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50]],
	["image/tiff", [0x49, 0x49, 0x2a, 0x00]],
	["image/tiff", [0x4d, 0x4d, 0x00, 0x2a]],
	["image/bmp", [0x42, 0x4d]],
];

/** The brands in a HEIF file's first box that mean HEIC. */
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"]);

/**
 * The media type of the picture in `bytes`, from its first bytes, or null
 * for one it doesn't know. AVIF shares HEIC's container and counts as
 * unknown.
 */
export const pictureMime = (bytes: Uint8Array): string | null => {
	const found = SIGNATURES.find(([, signature]) =>
		signature.every((byte, at) => byte === null || bytes[at] === byte)
	);
	if (found) return found[0];
	const ascii = (from: number) => String.fromCharCode(...bytes.subarray(from, from + 4));
	if (bytes.length < 16 || ascii(4) !== "ftyp") return null;
	const size = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
	const brands = [ascii(8)];
	for (let at = 16; at + 4 <= Math.min(size, bytes.length); at += 4) brands.push(ascii(at));
	if (brands.some((brand) => HEIC_BRANDS.has(brand))) return "image/heic";
	if (brands.some((brand) => brand === "avif" || brand === "avis")) return null;
	return brands[0] === "mif1" || brands[0] === "msf1" ? "image/heif" : null;
};

/** The usual file extension for a picture's media type, without the dot. */
export const pictureExtension = (mime: string): string => {
	if (mime === "image/jpeg") return "jpg";
	return /^image\/[a-z]+$/.test(mime) ? mime.slice("image/".length) : "png";
};

/** Other extensions that name a picture's media type. */
const ALSO = new Map([
	["jpeg", "image/jpeg"],
	["tif", "image/tiff"],
]);

/**
 * `name` for a picture of type `mime`: as it is when its extension fits,
 * or with the usual one, such as a copied `IMG_1070.HEIC` whose bytes came
 * as JPEG.
 */
export const pictureName = (name: string, mime: string): string => {
	const dot = name.lastIndexOf(".");
	const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
	const usual = pictureExtension(mime);
	if (extension === usual || ALSO.get(extension) === mime) return name;
	return `${dot > 0 ? name.slice(0, dot) : name}.${usual}`;
};
