// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { hydrateRoot } from "react-dom/client";
import { App } from "./App";
import type { Dict } from "./lib/i18n";
import type { PageData } from "./model";
import "./styles.css";

// Each language is a chunk of its own, so a page loads only its own strings.
const dicts = import.meta.glob<Dict>("./i18n/*.json", { import: "default" });

/**
 * Hydrates the prerendered page from the data the build put next to it, so
 * the first render in the browser matches the HTML exactly.
 */
const start = async () => {
	const script = document.getElementById("page-data");
	const root = document.getElementById("root");
	if (!script?.textContent || !root) return;
	const page = JSON.parse(script.textContent) as PageData;
	const load = dicts[`./i18n/${page.locale}.json`];
	if (!load) return;
	hydrateRoot(root, <App page={page} dict={await load()} />);
};

void start();
