// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Saving a picture shown whole to the phone's photos, and sharing it. Both
// start from a copy in a folder of its own in the cache, named as the shared
// save-picture module says, since Photos and the share sheet go by the file's
// extension. Saving asks only to add photos, never to read them.

import { t } from "@maxhq/shared/i18n";

import { Directory, File, Paths } from "expo-file-system";
import { Asset, requestPermissionsAsync } from "expo-media-library";
import { Share } from "react-native";

import {
	dataUrlBytes,
	pictureFileName,
	pictureFormat,
} from "@maxhq/shared/agent-view/save-picture";

// A copy of the picture at `url`, a data URL or a file, under the name it saves as.
const copyOf = async (url: string, name: string): Promise<File> => {
	const folder = new Directory(Paths.cache, "shared");
	folder.create({ intermediates: true, idempotent: true });
	const copy = new File(folder, pictureFileName(name, pictureFormat(url, name)));
	const bytes = dataUrlBytes(url);
	if (bytes) await copy.write(bytes);
	else await new File(url).copy(copy, { overwrite: true });
	return copy;
};

/** Adds the picture at `url`, called `name`, to the phone's photos. */
export const savePicture = async (url: string, name: string): Promise<void> => {
	const { granted } = await requestPermissionsAsync(true);
	if (!granted) throw new Error(t("Allow MaxHQ to add photos in Settings to save pictures."));
	const copy = await copyOf(url, name);
	try {
		await Asset.create(copy.uri);
	} finally {
		copy.delete();
	}
};

/**
 * Hands a copy of the picture at `url`, called `name`, to the share sheet.
 * Resolves to false, since the sheet says how it went on its own.
 */
export const sharePicture = async (url: string, name: string): Promise<false> => {
	const copy = await copyOf(url, name);
	await Share.share({ url: copy.uri });
	return false;
};
