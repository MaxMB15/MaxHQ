// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { inlineCommand } from "./inline-command";

// Inline code agents write for a command, as their replies have it.
const COMMANDS = [
	"pnpm test",
	"pnpm guide:map",
	"pnpm --filter ./site build",
	"npm install",
	"npm run dev",
	"npx expo install --check",
	"yarn add --dev vitest",
	"make test",
	"make -j8",
	"cargo test -p example-app --lib -- --nocapture",
	"cargo +nightly fmt",
	"git status",
	"git diff --stat",
	"git push origin main",
	"git checkout -b feat/login",
	"git add -A",
	"git add -p",
	"git commit --amend",
	'git commit -m "Fix <Login> on X.Y and the rest"',
	"git show HEAD@{1}",
	"gh auth login",
	"gh pr create",
	"gh pr --help",
	"gh api repos/{owner}/{repo}/branches",
	"docker compose up -d",
	"docker ps",
	"kubectl get pods",
	"brew install ripgrep",
	"sudo systemctl restart nginx",
	"sudo nixos-rebuild switch --rollback",
	"CI=1 pnpm test",
	"cd apps/desktop && pnpm build",
	"git log --oneline | head -20",
	"base64 -i upload.p12 | tr -d '\\n'",
	"ls -la",
	"ls src/*.{ts,tsx}",
	"node --version",
	"node server.js",
	"python3 -m http.server 8000",
	"pnpm build > build.log 2>&1",
	"patch -p1 < fix.patch",
	"open dist/index.html",
	"rm -rf node_modules",
	"kill 4242",
	"sleep 5",
	"ssh devbox",
	"curl -fsS https://example.com/health",
	"export NODE_ENV=production",
	"claude --resume",
	"claude mcp list",
	"./gradlew",
	"./gradlew assembleDebug",
	"./scripts/deploy.sh staging",
	"./build.sh && ./run.sh",
	"~/bin/backup.sh",
	"scripts/check.sh --fast",
];

// Inline code for anything else, some of it close to a command.
const OTHERS = {
	"a bare name": ["make", "docker", "pnpm", "ls", "git", "claude", "$ make", "sudo"],
	"a function or code": [
		"open()",
		"find(b)",
		"sort(names, byDate)",
		"export const a = 1",
		"import { a } from './a'",
		"echo $x;",
	],
	"a flag": ["--watch", "-v", "--filter ./site", "-D warnings", "-p maxd"],
	"a setting": [
		"NODE_ENV=production",
		"PORT=3000",
		"node = 22",
		"retention-days: 1",
		"git.autofetch: true",
		"source == sdk",
	],
	"a branch, a repo or a package": [
		"feat/login",
		"origin/main",
		"example/example-app",
		"@scope/package",
		"docs/plans",
	],
	"a version": [
		"v0.1.13",
		"node 22",
		"node 22.1.0",
		"node >= 22",
		"node >=22.1",
		"pnpm ^12.8",
		"python 3",
		"git version 2.43.0",
	],
	"a file": [
		"src/main.rs",
		"README.md",
		"Makefile",
		"src/a.ts:12",
		"/usr/bin/env",
		"bin/setup",
		// The file's link opens these when they're there.
		"./scripts/deploy.sh",
		"scripts/deploy.sh",
	],
	"a name with nothing to work on": [
		"git add",
		"git worktree add",
		"git checkout",
		"git checkout --ours",
		"git rev-parse --short",
		"gh secret set",
		"gh pr",
		"npm run",
		"pnpm add",
		"pnpm -s",
		"pip install",
		"pip -q install",
		"docker compose",
		"docker run --rm",
		"cargo deny",
		"claude mcp",
		"xcrun simctl",
		"rm -rf",
		"mkdir -p",
		"grep -r",
		"tail -f",
		"head -20",
		"kill -9",
		"bash -c",
		"systemctl --user",
	],
	"one with a part to fill in": [
		"git checkout <branch>",
		"ssh <user>@example.com",
		"cargo test -p <crate> --lib",
		"./scripts/deploy.sh <target>",
		"npm version major|minor|patch",
		"node scripts/version.mjs set X.Y.Z",
		"gh secret set NAME --env production",
		"gh auth login --hostname YOUR_HOST",
		"bun scripts/generate.ts --resource {service}",
		"export GH_TOKEN=...",
		"git commit ...",
		"export GH_TOKEN=\u2026",
	],
	"a script's line": ["set -e", "set -euo pipefail", "if [ -f a ]; then", "#!/bin/sh"],
	"words, output or a key": [
		"make changes",
		"time tracking",
		"git hooks",
		"cargo test failed",
		"npm warn deprecated example@1.0.0",
		"fix: the login",
		"GET /api/users",
		"select * from users",
		"/compact",
		"/release patch",
		"Cmd + K",
	],
	"more than one line, or none": ["git add -A\ngit commit", "", "  "],
};

describe("the command in inline code", () => {
	it.each(COMMANDS)("is %s", (code) => {
		expect(inlineCommand(code)).toBe(code);
	});

	it.each(Object.entries(OTHERS).flatMap(([kind, codes]) => codes.map((code) => [kind, code])))(
		"isn't there for %s, %s",
		(_, code) => {
			expect(inlineCommand(code)).toBeNull();
		}
	);

	it("comes without its prompt, after which any program counts", () => {
		expect(inlineCommand(" $ pnpm test ")).toBe("pnpm test");
		expect(inlineCommand("$ example-cli deploy")).toBe("example-cli deploy");
		expect(inlineCommand("example-cli deploy")).toBeNull();
	});
});
