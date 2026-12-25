// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The interface's words in English.

import desktop from "../locales/en/desktop.json";
import mobile from "../locales/en/mobile.json";
import settings from "../locales/en/settings.json";
import shared from "../locales/en/shared.json";
import speech from "../locales/en/speech.json";

export default { ...shared, ...desktop, ...settings, ...mobile, ...speech };
