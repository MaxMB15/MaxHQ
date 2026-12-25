// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { initInline as loadQuietmark } from "@quietmark/core/inline";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { languageReady, setInterfaceOs } from "@maxhq/shared/i18n";
import App from "./App";
import { watchLanguage } from "./app/language";
import { watchApprovalPrefs } from "./app/approval-prefs";
import { watchInterfaceSize } from "./app/interface-size";
import { watchPromptPrefs } from "./app/prompt-prefs";
import { watchTheme } from "./app/theme";
import { watchWindowScroll } from "./app/window-scroll";
import { ComposerNativeProvider } from "./composer";
import { watchBindings } from "./keys/bindings";
import * as native from "./native";
import { watchContextMenu, watchReloadKeys } from "./native/context-guard";
import { appOs } from "./native/platform";
import { watchDevicePixel } from "./native/zoom";
import { watchRawClipboard } from "./raw-clipboard/actions";
import { watchClipboardPrefs } from "./raw-clipboard/prefs";
import "./styles/globals.css";

// Before anything draws, so the first frame already has this system's fonts,
// window chrome and wording.
document.documentElement.dataset.os = appOs();
setInterfaceOs(appOs());

// The text boxes draw Markdown with Quietmark, whose core is WebAssembly.
// Its bytes come in with the scripts, as the app's policy lets no page
// fetch them, and it loads before anything draws.
loadQuietmark();

watchTheme();
watchPromptPrefs();
watchApprovalPrefs();
watchLanguage();
watchContextMenu();
watchReloadKeys();
watchWindowScroll();
watchBindings();
watchDevicePixel();
watchInterfaceSize();
// Before anything else listens for keys, so the raw text keys come first.
watchClipboardPrefs();
watchRawClipboard();

// English is here already. Any other language is once its words are in, so
// the first frame is in the right one.
void languageReady().then(() =>
	createRoot(document.getElementById("root")!).render(
		<StrictMode>
			<ComposerNativeProvider value={native}>
				<App />
			</ComposerNativeProvider>
		</StrictMode>
	)
);
