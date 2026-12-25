// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The photos, videos and files the paperclip adds: from the photo library,
// a new photo from the camera, or any file from the system's file picker.
// Each comes back as a picked file the box stages, and nothing when you
// cancel. The pickers copy what you pick into the app's caches folder, so
// the box can upload it from there, or read its bytes only once it stages.
// The copy takes the picked file's own name, since the device names an
// upload after its file. The box deletes such a copy once it isn't needed,
// and never a file the app didn't copy, as picked-copies.ts tells.
//
// The camera takes photos only. Recording a video needs the microphone,
// which the app doesn't ask for.

import { t } from "@maxhq/shared/i18n";

import { extensionOf } from "@maxhq/shared/agent-view/viewer-files";
import { pictureName } from "@maxhq/shared/composer/images";
import type { PickedFile } from "@maxhq/shared/composer/staging";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";

import { pathOf } from "../../data/native-source";
import { videoLook } from "../../platform/video";
import { copyName, discarder, ownCopy } from "./picked-copies";

/** Where the paperclip takes a file from. */
export type PickFrom = "library" | "camera" | "files";

/** What a pick gave: the files, or why there are none. */
export type Picked = { readonly files: PickedFile[] } | { readonly failure: string };

const lastPart = (uri: string): string => decodeURIComponent(uri.split("/").pop() ?? "");

// Deletes a picker's copy, which may have gone already with the rest of the cache.
const removeCopy = (copy: File | Directory) => {
	try {
		if (copy.exists) copy.delete();
	} catch (error) {
		console.warn("Couldn't delete a picked file's copy", error);
	}
};

/**
 * A picker's copy at `uri` moved to a folder of its own under the name
 * `name`, with what deletes it. The pickers name a copy by a UUID, which
 * the agent and the conversation would show. One that can't move, and a
 * file the app didn't copy, stay as they are.
 */
const named = (
	uri: string,
	name: string
): Pick<PickedFile, "path" | "discard"> & { uri: string } => {
	const path = uri.startsWith("file://") ? pathOf(uri) : null;
	const cache = pathOf(Paths.cache.uri);
	const copy = path === null ? null : new File(uri);
	if (path === null || copy === null || !ownCopy(path, cache))
		return { uri, path, discard: undefined };
	try {
		const folder = new Directory(`${uri}.d`);
		folder.create({ idempotent: true });
		copy.moveSync(new File(folder, copyName(name)));
		return {
			uri: copy.uri,
			path: pathOf(copy.uri),
			discard: discarder(pathOf(folder.uri), cache, () => removeCopy(folder)),
		};
	} catch (error) {
		console.warn("Couldn't name a picked file's copy", error);
		return { uri, path, discard: discarder(path, cache, () => removeCopy(copy)) };
	}
};

const pickedOf = async (asset: {
	readonly uri: string;
	readonly name: string;
	readonly mime: string;
	readonly size: number | null;
	/** How long a video runs, in milliseconds, when the picker says. */
	readonly length?: number | null;
}): Promise<PickedFile> => {
	const { uri, path, discard } = named(asset.uri, asset.name);
	const look = asset.mime.startsWith("video/") && path !== null ? await videoLook(path) : null;
	return {
		name: asset.name,
		mime: asset.mime,
		size: asset.size,
		preview: asset.mime.startsWith("image/") ? uri : (look?.poster ?? null),
		length: asset.length ?? look?.length ?? null,
		path,
		read: async () => new File(uri).bytes(),
		discard,
	};
};

/** `name` with the extension its copy at `uri` has, when it has none of its own. */
const withExtension = (name: string, uri: string): string => {
	const extension = extensionOf(name) === "" ? extensionOf(lastPart(uri)) : "";
	return extension === "" ? name : `${name}.${extension}`;
};

const photosAndVideos = async (result: ImagePicker.ImagePickerResult): Promise<PickedFile[]> =>
	Promise.all(
		(result.assets ?? []).map((asset) => {
			const { uri } = asset;
			const name = asset.fileName || lastPart(uri);
			const size = asset.fileSize ?? null;
			if (asset.type === "video" || asset.mimeType?.startsWith("video/"))
				return pickedOf({
					uri,
					name: withExtension(name || "video", uri),
					mime: asset.mimeType ?? "video/mp4",
					size,
					length: asset.duration ?? null,
				});
			const mime = asset.mimeType ?? "image/jpeg";
			// A photo that comes in another format than it was taken in, such as
			// a HEIC one as JPEG, keeps its name, so the name takes the
			// extension its bytes call for.
			return pickedOf({ uri, name: pictureName(name || "photo.jpg", mime), mime, size });
		})
	);

/**
 * How the photo library opens: photos and videos together, as many as you
 * like. Each comes as the phone keeps it, since the other way has iOS make
 * a new H.264 video of an HEVC one, which takes minutes for a long one in
 * 4K. The core turns a HEIC photo into a JPEG as it uploads, so every agent
 * can see it. A device that doesn't take uploads gets the bytes as they are,
 * 8 MiB at most, so there iOS makes the JPEG.
 */
const libraryOptions = (uploads: boolean): ImagePicker.ImagePickerOptions => ({
	mediaTypes: ["images", "videos"],
	allowsMultipleSelection: true,
	preferredAssetRepresentationMode: uploads
		? ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current
		: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
	videoExportPreset: ImagePicker.VideoExportPreset.Passthrough,
});

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/**
 * Opens the picker `from` names and gives what you picked, for a device
 * that takes uploads or not. A file that's in iCloud downloads first, so
 * this can take a while after the picker has closed.
 */
export const pickFiles = async (from: PickFrom, uploads: boolean): Promise<Picked> => {
	try {
		switch (from) {
			case "library":
				return {
					files: await photosAndVideos(
						await ImagePicker.launchImageLibraryAsync(libraryOptions(uploads))
					),
				};
			case "camera": {
				const allowed = await ImagePicker.requestCameraPermissionsAsync();
				if (!allowed.granted)
					return { failure: t("Allow the camera in Settings to take a photo.") };
				return {
					files: await photosAndVideos(
						await ImagePicker.launchCameraAsync({ mediaTypes: ["images"] })
					),
				};
			}
			case "files": {
				const result = await DocumentPicker.getDocumentAsync({
					multiple: true,
					copyToCacheDirectory: true,
				});
				return {
					files: await Promise.all(
						(result.assets ?? []).map((asset) =>
							pickedOf({
								uri: asset.uri,
								name: asset.name || lastPart(asset.uri) || "file",
								mime: asset.mimeType ?? "application/octet-stream",
								size: asset.size ?? null,
							})
						)
					),
				};
			}
		}
	} catch (error) {
		return { failure: t("Couldn't attach it: {{error}}", { error: messageOf(error) }) };
	}
};
