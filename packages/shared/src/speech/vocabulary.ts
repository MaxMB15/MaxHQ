// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The words a recording should get right. A speech model writes "use
// effect" and "kubernetes" as it learned them, and picks the spelling it's
// given here when that sounds the same. It never writes a word nobody said.

/** The most words a recording takes. The model keeps the first ones. */
export const MOST_WORDS = 200;

/** The longest one. A path's last part is about as long as they get. */
const LONGEST = 60;

/** Words developers say that speech models spell their own way. */
export const DEVELOPER_WORDS: readonly string[] = [
	"useEffect",
	"useState",
	"useMemo",
	"useRef",
	"kubectl",
	"Kubernetes",
	"pnpm",
	"npm",
	"npx",
	"README",
	"TypeScript",
	"JavaScript",
	"Node.js",
	"Next.js",
	"Vite",
	"Vitest",
	"ESLint",
	"Prettier",
	"Tailwind",
	"package.json",
	"tsconfig.json",
	"JSON",
	"YAML",
	"TOML",
	"Markdown",
	"GitHub",
	"GitLab",
	"rebase",
	"worktree",
	"cherry-pick",
	"pull request",
	"merge request",
	"CI/CD",
	"Dockerfile",
	"Terraform",
	"PostgreSQL",
	"Postgres",
	"SQLite",
	"Redis",
	"GraphQL",
	"gRPC",
	"WebSocket",
	"OAuth",
	"JWT",
	"UUID",
	"regex",
	"async",
	"await",
	"cargo",
	"clippy",
	"rustfmt",
	"tokio",
	"serde",
	"Cargo.toml",
	"Tauri",
	"pytest",
	"FastAPI",
	"Django",
	"SwiftUI",
	"Xcode",
	"Kotlin",
	"Gradle",
	"macOS",
	"iOS",
	"NixOS",
	"localhost",
	"stdout",
	"stderr",
	"stdin",
	".env",
	".gitignore",
	"changelog",
	"monorepo",
	"middleware",
	"webhook",
	"Codex",
	"MCP",
	"origin/dev",
	"origin/main",
];

/** What a recording's words come from, the most important first. */
export type Spoken = {
	/** The words you added in Settings. */
	readonly yours: readonly string[];
	/** Names from what you're looking at: files, branches, projects and agents. */
	readonly names: readonly string[];
};

/** A name as you'd say it: a path by its last part. */
const said = (name: string): string => name.replace(/\/+$/, "").split("/").at(-1) ?? "";

/** The words for a recording: yours, then the names around it, then the ones developers say. */
export const vocabulary = ({ yours, names }: Spoken): string[] => {
	const words = new Map<string, string>();
	for (const word of [...yours, ...names.map(said), ...DEVELOPER_WORDS]) {
		const clean = word.trim();
		// One letter would pull every word it starts toward it.
		if (clean.length < 2 || clean.length > LONGEST || /[\n\r]/.test(clean)) continue;
		if (!words.has(clean.toLowerCase())) words.set(clean.toLowerCase(), clean);
	}
	return [...words.values()].slice(0, MOST_WORDS);
};
