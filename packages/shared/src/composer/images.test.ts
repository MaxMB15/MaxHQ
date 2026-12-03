// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ModelChoice } from "../bindings";
import { modelWithoutImages } from "../agent-view/controls";
import { account } from "../test/build";

import { fittedNote, imageNote, pictureExtension, pictureMime, pictureName } from "./images";

const CURSOR: ModelChoice[] = [
	{ id: "default", label: "Auto", default: true },
	{ id: "glm-5p3-flash", label: "GLM 5.3 Flash", default: false, no_images: true },
	{ id: "composer-2.5", label: "Composer 2.5", default: false },
];

describe("modelWithoutImages", () => {
	it("names a model that can't read images", () => {
		expect(modelWithoutImages("glm-5p3-flash", CURSOR)).toBe("GLM 5.3 Flash");
	});

	it("gives null for a model that reads them, or one the list doesn't know", () => {
		expect(modelWithoutImages("composer-2.5", CURSOR)).toBeNull();
		expect(modelWithoutImages(null, CURSOR)).toBeNull();
		expect(modelWithoutImages("glm-6", CURSOR)).toBeNull();
		expect(modelWithoutImages("glm-5p3-flash", [])).toBeNull();
	});

	it("reads the account's default when the agent names no model", () => {
		const glm = CURSOR.map((choice) => ({ ...choice, default: choice.id === "glm-5p3-flash" }));
		expect(modelWithoutImages(null, glm)).toBe("GLM 5.3 Flash");
	});
});

describe("imageNote", () => {
	const cursor = account({ id: "a-cursor", vendor: "cursor", label: "Cursor" });

	it("says a model that can't read images gets the file path", () => {
		expect(imageNote(cursor, "glm-5p3-flash", CURSOR)).toBe(
			"GLM 5.3 Flash can't see images. The agent gets the file path instead."
		);
		expect(imageNote(cursor, "composer-2.5", CURSOR)).toBeNull();
		expect(imageNote(undefined, "composer-2.5", CURSOR)).toBeNull();
	});

	it("says a local ACP agent that takes no images gets the file path", () => {
		const gemini = account({
			id: "a-acp",
			vendor: "acp",
			label: "Gemini",
			acp: { images: false },
		});
		expect(imageNote(gemini, null, [])).toBe(
			"Gemini doesn't take images, so they go as file paths in the message."
		);
		const sees = account({
			id: "a-acp",
			vendor: "acp",
			label: "Gemini",
			acp: { images: true },
		});
		expect(imageNote(sees, null, [])).toBeNull();
	});
});

describe("fittedNote", () => {
	it("says what maxd did to a picture, and nothing for one it left alone", () => {
		expect(fittedNote(undefined)).toBeNull();
		expect(fittedNote(null)).toBeNull();
		expect(fittedNote({ from: "HEIC" })).toBe("Converted from HEIC");
		expect(fittedNote({ long_edge: 2000 })).toBe("Resized to 2000 px");
		expect(fittedNote({ from: "TIFF", long_edge: 2000 })).toBe(
			"Converted from TIFF and resized to 2000 px"
		);
		expect(fittedNote({})).toBe("Compressed to fit");
	});
});

describe("pictureMime", () => {
	const bytes = (...parts: (string | number[])[]) =>
		new Uint8Array(
			parts.flatMap((part) =>
				typeof part === "string" ? [...part].map((c) => c.charCodeAt(0)) : part
			)
		);

	it("knows each picture format by its first bytes", () => {
		expect(pictureMime(bytes([0x89], "PNG\r\n"))).toBe("image/png");
		expect(pictureMime(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
		expect(pictureMime(bytes("GIF89a"))).toBe("image/gif");
		expect(pictureMime(bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 "))).toBe("image/webp");
		expect(pictureMime(bytes("II", [0x2a, 0]))).toBe("image/tiff");
		expect(pictureMime(bytes("MM", [0, 0x2a]))).toBe("image/tiff");
		expect(pictureMime(bytes("BM", [0, 0, 0, 0]))).toBe("image/bmp");
		expect(pictureMime(bytes([0, 0, 0, 24], "ftypheic", [0, 0, 0, 0], "mif1heic"))).toBe(
			"image/heic"
		);
		// An iPhone photo can name mif1 first and HEIC among the others.
		expect(pictureMime(bytes([0, 0, 0, 24], "ftypmif1", [0, 0, 0, 0], "mif1heic"))).toBe(
			"image/heic"
		);
		expect(pictureMime(bytes([0, 0, 0, 20], "ftypmif1", [0, 0, 0, 0], "mif1"))).toBe(
			"image/heif"
		);
	});

	it("knows nothing of AVIF, text or too few bytes", () => {
		expect(pictureMime(bytes([0, 0, 0, 24], "ftypavif", [0, 0, 0, 0], "mif1avif"))).toBeNull();
		expect(pictureMime(bytes("hello, world"))).toBeNull();
		expect(pictureMime(new Uint8Array())).toBeNull();
		expect(pictureMime(bytes([0, 0, 0, 8], "ftyp"))).toBeNull();
	});

	it("names the usual extension for a type", () => {
		expect(pictureExtension("image/jpeg")).toBe("jpg");
		expect(pictureExtension("image/heic")).toBe("heic");
		expect(pictureExtension("image/png")).toBe("png");
		expect(pictureExtension("application/octet-stream")).toBe("png");
	});
});

describe("pictureName", () => {
	it("keeps a name whose extension fits and fixes one that doesn't", () => {
		expect(pictureName("IMG_1070.jpeg", "image/jpeg")).toBe("IMG_1070.jpeg");
		expect(pictureName("IMG_1070.JPG", "image/jpeg")).toBe("IMG_1070.JPG");
		expect(pictureName("scan.tif", "image/tiff")).toBe("scan.tif");
		expect(pictureName("IMG_1071.HEIC", "image/jpeg")).toBe("IMG_1071.jpg");
		expect(pictureName("photo", "image/png")).toBe("photo.png");
		expect(pictureName(".hidden", "image/gif")).toBe(".hidden.gif");
	});
});
