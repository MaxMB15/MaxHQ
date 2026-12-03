// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { dataUrlBytes, pictureFileName, pictureFormat } from "./save-picture";

describe("pictureFormat", () => {
	it("takes a data URL's type", () => {
		expect(pictureFormat("data:image/jpeg;base64,AAAA", "shot.png")).toEqual({
			type: "image/jpeg",
			extension: "jpg",
		});
		expect(
			pictureFormat("data:image/svg+xml;charset=utf-8,%3Csvg%3E", "diagram").extension
		).toBe("svg");
		expect(pictureFormat("data:IMAGE/JPG,AAAA", "x").extension).toBe("jpg");
	});

	it("takes the extension of the file the URL names", () => {
		expect(pictureFormat("file:///cache/media/abc123.webp", "photo.png").extension).toBe(
			"webp"
		);
		expect(pictureFormat("maxmedia://localhost/abc123.JPEG?v=2#zoom", "photo").extension).toBe(
			"jpg"
		);
		expect(pictureFormat("http://maxmedia.localhost/abc.tif", "scan").type).toBe("image/tiff");
	});

	it("falls back to the name, then to PNG", () => {
		expect(
			pictureFormat("data:application/octet-stream;base64,AAAA", "photo.gif").extension
		).toBe("gif");
		expect(pictureFormat("maxmedia://localhost/abc123", "photo.heic").extension).toBe("heic");
		expect(pictureFormat("maxmedia://localhost/abc123", "photo")).toEqual({
			type: "image/png",
			extension: "png",
		});
	});
});

describe("pictureFileName", () => {
	const png = pictureFormat("", "a.png");
	const jpeg = pictureFormat("", "a.jpg");

	it("keeps a name's own extension of the same format", () => {
		expect(pictureFileName("Holiday.jpeg", jpeg)).toBe("Holiday.jpeg");
		expect(pictureFileName("Holiday.JPG", jpeg)).toBe("Holiday.JPG");
		expect(pictureFileName("scan.tif", pictureFormat("", "x.tiff"))).toBe("scan.tif");
	});

	it("swaps another picture extension for the format's", () => {
		expect(pictureFileName("Holiday.png", jpeg)).toBe("Holiday.jpg");
	});

	it("adds the extension to any other name", () => {
		expect(pictureFileName("Screenshot at 10.30.12", png)).toBe("Screenshot at 10.30.12.png");
		expect(pictureFileName("report.final", jpeg)).toBe("report.final.jpg");
		expect(pictureFileName("diagram", png)).toBe("diagram.png");
	});

	it("leaves out characters a file name can't hold", () => {
		expect(pictureFileName('a/b\\c:d*e?"f"<g>|h\ni.png', png)).toBe("a b c d e f g h i.png");
		expect(pictureFileName("..hidden...png", png)).toBe("hidden.png");
		expect(pictureFileName("  trailing . .png", png)).toBe("trailing.png");
	});

	it("names a picture with no usable name 'image'", () => {
		expect(pictureFileName("", png)).toBe("image.png");
		expect(pictureFileName("///", jpeg)).toBe("image.jpg");
		expect(pictureFileName("....png", png)).toBe("image.png");
	});

	it("cuts a long name without splitting a character", () => {
		const name = pictureFileName(`${"😀".repeat(150)}.png`, png);
		expect([...name]).toHaveLength(104);
		expect(name.endsWith("😀.png")).toBe(true);
	});
});

describe("dataUrlBytes", () => {
	it("decodes base64", () => {
		expect(dataUrlBytes("data:image/png;base64,iVBO\nRw0=")).toEqual(
			new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])
		);
	});

	it("decodes percent-encoded text as UTF-8", () => {
		expect(dataUrlBytes("data:image/svg+xml;charset=utf-8,%3Csvg%3E%C3%A9")).toEqual(
			new TextEncoder().encode("<svg>é")
		);
	});

	it("takes a percent-encoded byte that isn't UTF-8, and a character left unencoded", () => {
		expect(dataUrlBytes("data:image/svg+xml,%FF%A")).toEqual(
			new Uint8Array([0xff, 0x25, 0x41])
		);
		expect(dataUrlBytes("data:image/svg+xml,<svg>é")).toEqual(
			new TextEncoder().encode("<svg>é")
		);
	});

	it("gives null for anything else", () => {
		expect(dataUrlBytes("maxmedia://localhost/abc.png")).toBeNull();
		expect(dataUrlBytes("data:image/png;base64,***")).toBeNull();
		expect(dataUrlBytes("data:image/svg+xml,\ud800")).toBeNull();
	});
});
