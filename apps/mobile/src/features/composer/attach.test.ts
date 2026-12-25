// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What each of the paperclip's pickers is asked for, and what a pick
// becomes, with the system's pickers and files replaced by fakes.

import { beforeEach, describe, expect, it, vi } from "vitest";

const CACHE = "file:///app/Caches";

const fake = vi.hoisted(() => ({
	files: new Set<string>(),
	library: vi.fn(),
	camera: vi.fn(),
	cameraAllowed: vi.fn(),
	documents: vi.fn(),
	look: vi.fn(),
	/** Whether moving a copy fails, as on a full disk. */
	stuck: { now: false },
}));

vi.mock("expo-image-picker", () => ({
	UIImagePickerPreferredAssetRepresentationMode: {
		Automatic: "automatic",
		Compatible: "compatible",
		Current: "current",
	},
	VideoExportPreset: { Passthrough: 0 },
	launchImageLibraryAsync: fake.library,
	launchCameraAsync: fake.camera,
	requestCameraPermissionsAsync: fake.cameraAllowed,
}));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: fake.documents }));
vi.mock("../../platform/video", () => ({ videoLook: fake.look }));
vi.mock("../../data/native-source", () => ({
	pathOf: (uri: string) => decodeURIComponent(uri.replace(/^file:\/\//, "")).replace(/\/$/, ""),
}));
vi.mock("expo-file-system", () => {
	class Directory {
		constructor(readonly uri: string) {}
		create() {
			fake.files.add(this.uri);
		}
		get exists() {
			return fake.files.has(this.uri);
		}
		delete() {
			for (const file of [...fake.files])
				if (file === this.uri || file.startsWith(`${this.uri}/`)) fake.files.delete(file);
		}
	}
	class File {
		uri: string;
		constructor(folder: string | Directory, name?: string) {
			this.uri =
				typeof folder === "string" ? folder : `${folder.uri}/${encodeURIComponent(name!)}`;
		}
		get exists() {
			return fake.files.has(this.uri);
		}
		moveSync(to: File) {
			if (fake.stuck.now) throw new Error("No space left");
			fake.files.delete(this.uri);
			fake.files.add(to.uri);
			this.uri = to.uri;
		}
		delete() {
			fake.files.delete(this.uri);
		}
		async bytes() {
			return new Uint8Array(fake.files.has(this.uri) ? 3 : 0);
		}
	}
	return { Directory, File, Paths: { cache: { uri: "file:///app/Caches" } } };
});

const { pickFiles } = await import("./attach");

const RECORDING = {
	uri: `${CACHE}/ImagePicker/1F2E.mp4`,
	type: "video",
	fileName: "RPReplay_Final 1.mp4",
	fileSize: 48_000_000,
	mimeType: "video/mp4",
	duration: 42_300,
	width: 1178,
	height: 2556,
};

const gives = (...assets: object[]) => {
	for (const { uri } of assets as { uri: string }[]) fake.files.add(uri);
	return { canceled: false, assets };
};

const filesOf = (picked: Awaited<ReturnType<typeof pickFiles>>) => {
	if ("failure" in picked) throw new Error(picked.failure);
	return picked.files;
};

beforeEach(() => {
	vi.resetAllMocks();
	fake.files.clear();
	fake.stuck.now = false;
	fake.look.mockResolvedValue({ length: 42_000, poster: "data:image/jpeg;base64,AA" });
});

describe("the photo library", () => {
	it("offers photos and videos together, each as the phone keeps it", async () => {
		fake.library.mockResolvedValue({ canceled: true, assets: null });
		expect(await pickFiles("library", true)).toEqual({ files: [] });
		expect(fake.library).toHaveBeenCalledWith({
			mediaTypes: ["images", "videos"],
			allowsMultipleSelection: true,
			preferredAssetRepresentationMode: "current",
			videoExportPreset: 0,
		});
	});

	it("has iOS make the JPEG for a device that takes only bytes", async () => {
		fake.library.mockResolvedValue({ canceled: true, assets: null });
		await pickFiles("library", false);
		expect(fake.library.mock.calls[0]?.[0]).toMatchObject({
			mediaTypes: ["images", "videos"],
			preferredAssetRepresentationMode: "compatible",
		});
	});

	it("gives a video under its own name, with its length and a poster", async () => {
		fake.library.mockResolvedValue(gives(RECORDING));
		const [video] = filesOf(await pickFiles("library", true));
		expect(video).toMatchObject({
			name: "RPReplay_Final 1.mp4",
			mime: "video/mp4",
			size: 48_000_000,
			length: 42_300,
			preview: "data:image/jpeg;base64,AA",
			path: "/app/Caches/ImagePicker/1F2E.mp4.d/RPReplay_Final 1.mp4",
		});
		expect(fake.look).toHaveBeenCalledWith(video?.path);
		expect(await video?.read()).toHaveLength(3);
		video?.discard?.();
		expect([...fake.files]).toEqual([]);
	});

	it("gives a video without a poster when the phone can't make one", async () => {
		fake.look.mockResolvedValue(null);
		fake.library.mockResolvedValue(
			gives({ ...RECORDING, fileName: null, duration: null, mimeType: undefined })
		);
		const [video] = filesOf(await pickFiles("library", true));
		expect(video).toMatchObject({
			name: "1F2E.mp4",
			mime: "video/mp4",
			preview: null,
			length: null,
		});
	});

	it("gives a name without an extension the one its copy has", async () => {
		fake.library.mockResolvedValue(gives({ ...RECORDING, fileName: "1000012345" }));
		expect(filesOf(await pickFiles("library", true))[0]?.name).toBe("1000012345.mp4");
	});

	it("shows a photo as its own picture, and names a converted one for its bytes", async () => {
		const photo = {
			uri: `${CACHE}/ImagePicker/3A.heic`,
			type: "image",
			fileName: "IMG_1071.HEIC",
			mimeType: "image/heic",
			fileSize: 5,
		};
		fake.library.mockResolvedValue(
			gives(photo, { ...photo, uri: `${CACHE}/ImagePicker/3B.jpg`, mimeType: "image/jpeg" })
		);
		const [kept, converted] = filesOf(await pickFiles("library", true));
		expect(kept).toMatchObject({
			name: "IMG_1071.HEIC",
			preview: `${CACHE}/ImagePicker/3A.heic.d/IMG_1071.HEIC`,
			length: null,
		});
		expect(converted?.name).toBe("IMG_1071.jpg");
		expect(fake.look).not.toHaveBeenCalled();
	});

	it("keeps a copy it can't rename, and still deletes it", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		fake.stuck.now = true;
		fake.library.mockResolvedValue(gives(RECORDING));
		const [video] = filesOf(await pickFiles("library", true));
		expect(video?.path).toBe("/app/Caches/ImagePicker/1F2E.mp4");
		video?.discard?.();
		expect(fake.files.has(RECORDING.uri)).toBe(false);
		expect(warn).toHaveBeenCalled();
	});

	it("says why what you picked didn't come", async () => {
		fake.library.mockRejectedValue(new Error("The video is in iCloud"));
		expect(await pickFiles("library", true)).toEqual({
			failure: "Couldn't attach it: The video is in iCloud",
		});
	});
});

describe("the camera", () => {
	it("takes photos only, since a video needs the microphone", async () => {
		fake.cameraAllowed.mockResolvedValue({ granted: true });
		fake.camera.mockResolvedValue({ canceled: true, assets: null });
		expect(await pickFiles("camera", true)).toEqual({ files: [] });
		expect(fake.camera).toHaveBeenCalledWith({ mediaTypes: ["images"] });
	});

	it("says to allow it when it's off", async () => {
		fake.cameraAllowed.mockResolvedValue({ granted: false });
		expect(await pickFiles("camera", true)).toEqual({
			failure: "Allow the camera in Settings to take a photo.",
		});
	});
});

describe("the file picker", () => {
	it("takes any file, a video with its length and poster from the phone", async () => {
		fake.documents.mockResolvedValue(
			gives(
				{
					uri: `${CACHE}/DocumentPicker/9C.mov`,
					name: "Demo.mov",
					mimeType: "video/quicktime",
					size: 9,
				},
				{ uri: `${CACHE}/DocumentPicker/9D.bin`, name: "dump.bin", size: 4 }
			)
		);
		const [video, other] = filesOf(await pickFiles("files", true));
		expect(fake.documents).toHaveBeenCalledWith({
			multiple: true,
			copyToCacheDirectory: true,
		});
		expect(video).toMatchObject({
			name: "Demo.mov",
			length: 42_000,
			path: "/app/Caches/DocumentPicker/9C.mov.d/Demo.mov",
		});
		expect(other).toMatchObject({
			name: "dump.bin",
			mime: "application/octet-stream",
			preview: null,
			length: null,
		});
	});

	it("leaves a file the app didn't copy where it is", async () => {
		fake.documents.mockResolvedValue(
			gives({ uri: "content://docs/7", name: "notes.txt", mimeType: "text/plain" })
		);
		const [file] = filesOf(await pickFiles("files", true));
		expect(file).toMatchObject({ path: null, size: null });
		expect(file?.discard).toBeUndefined();
	});
});
