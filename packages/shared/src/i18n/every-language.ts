// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Holds the words of every language from the start, for the phone, which
// loads its whole bundle anyway, and for tests, which change language and
// read the words right after. The desktop app loads a language when it's
// picked instead, see `loadLanguages` in i18n.ts.

import { addLanguage } from "../i18n";
import de from "./words/de";
import es from "./words/es";
import fr from "./words/fr";
import nl from "./words/nl";

addLanguage("nl", nl);
addLanguage("de", de);
addLanguage("fr", fr);
addLanguage("es", es);
