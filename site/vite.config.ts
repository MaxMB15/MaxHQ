// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import { BASE, pageOfPath } from "./src/lib/routes.ts";

const root = import.meta.dirname;

/**
 * Serves each page in development the way the build prerenders it: the
 * server renders the React tree into index.html, then the browser hydrates.
 * It uses the made-up release unless SITE_RELEASE_FIXTURE=0 asks for GitHub's,
 * so `pnpm dev` works offline.
 */
const prerenderInDev = (): Plugin => ({
	name: "maxhq-site-dev-render",
	apply: "serve",
	configureServer: (server) => {
		const env = {
			...process.env,
			SITE_RELEASE_FIXTURE: process.env.SITE_RELEASE_FIXTURE ?? "1",
		};
		server.middlewares.use(async (req, res, next) => {
			const url = new URL(req.url ?? "/", "http://localhost");
			const page = pageOfPath(url.pathname);
			if (!page || req.method !== "GET") return next();
			try {
				const entry = (await server.ssrLoadModule(
					"/src/entry-server.tsx"
				)) as typeof import("./src/entry-server");
				const inputs = await entry.loadInputs(root, env);
				const template = await server.transformIndexHtml(
					url.pathname,
					await readFile(path.join(root, "index.html"), "utf8")
				);
				const html = entry.fillTemplate(
					template,
					entry.renderPage(page.page, page.locale, inputs)
				);
				res.setHeader("Content-Type", "text/html; charset=utf-8");
				res.end(html);
			} catch (error) {
				server.ssrFixStacktrace(error as Error);
				next(error);
			}
		});
	},
});

export default defineConfig({
	base: BASE,
	plugins: [react(), tailwindcss(), prerenderInDev()],
	build: {
		outDir: "dist",
		emptyOutDir: true,
		// Fonts stay files of their own, so the browser caches them once for every page.
		assetsInlineLimit: 0,
	},
});
