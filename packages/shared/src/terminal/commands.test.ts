// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { shellCommands } from "./commands";
import { commandOfBlock, isCommandBlock } from "./shell";

// Blocks agents write with no language, as their replies have them.
const COMMANDS: Record<string, string> = {
	"one command": "pnpm test",
	"a command with flags and paths": "cargo test -p example-app --lib -- --nocapture",
	"several commands": "git switch -c feat/login\npnpm install\npnpm dev",
	"comments and blank lines": "# Build it\npnpm build\n\n# Then serve it\nnpx serve dist -p 8080",
	"a comment after a command": "pnpm build   # writes dist/\npnpm preview",
	"a chain": "cd apps/desktop && pnpm tauri dev",
	"a chain over lines": "cd apps/desktop &&\n  pnpm build &&\n  pnpm preview",
	"a pipe over lines": "git log --oneline |\n  head -20",
	"a continued line": "docker run --rm \\\n  -v $(pwd):/work \\\n  -p 8080:80 nginx",
	"a prompt with output": "$ git status --short\n M src/app.ts\n$ pnpm test\n ✓ 3 passed (1.2s)",
	"a prompt for a program of its own": "$ example-cli deploy --to staging",
	"a comment above a prompt": "# In the repo\n$ pnpm install",
	"a variable before a command": "CI=1 pnpm test",
	"a variable on its own line": "VERSION=1.4.0\ngit tag v$VERSION\ngit push origin v$VERSION",
	sudo: "sudo systemctl restart nginx",
	"sudo with a flag": "sudo -E apt install ripgrep",
	"a script here": "./scripts/deploy.sh staging",
	"a script with nothing after it": "./scripts/deploy.sh",
	"a gradle wrapper": "./gradlew",
	"a script's folder": "scripts/check.sh --fast",
	"a program's full path": "/usr/local/bin/example-cli --version",
	"quoted text that reads as a sentence": 'git commit -m "The fix for what was broken."',
	"a quote over lines": 'git commit -m "Fix the login\n\nIt was broken on Safari."',
	"a here-document":
		"cat > .env.local <<'EOF'\nAPI_URL=http://localhost:3000\nMode: the test one\nEOF",
	"a placeholder to fill in": "ssh <user>@example.com",
	"a web request": "curl -fsS https://example.com/health | jq .status",
	"remote commands": "ssh devbox 'cd ~/app && git pull'",
	"words that are programs":
		"make\nsort -u names.txt\nopen dist/index.html\nkill 4242\nnode server.js",
	"an agent's own command": "claude --resume 0199a7c2",
	"brackets in a glob": "ls src/*.{ts,tsx}",
	"a redirect": "pnpm build > build.log 2>&1",
	"shell settings": "set -euo pipefail\nexport NODE_ENV=production\nnpm start",
	"an indented block": "    npm ci\n    npm run build",
};

// Blocks that aren't commands, though some start with a program's name.
const OTHERS: Record<string, string> = {
	nothing: "\n\n",
	"only comments": "# Build it\n# Then serve it",
	"a file tree": "src/\n├── app.ts\n└── main.ts",
	"a list of files": "src/app.ts\nsrc/main.ts",
	"a list of scripts": "./scripts/build.sh\n./scripts/deploy.sh",
	"one file": "./src/app.ts",
	"a full path": "/opt/homebrew/bin/node",
	"a folder": "~/Library/Application Support/example",
	"a file with what's in it": "scripts/build.sh  builds the app\nscripts/deploy.sh  ships it",
	"a file and a line": "./src/app.ts:12: unused variable",
	"a list of tools": "git\nnode\npnpm",
	"a list of tools that run alone": "claude\ncodex",
	versions: "node v22.1.0\npnpm 12.8.1\ncargo 1.95.0 (abc1234 2026-01-01)",
	"a version": "git version 2.43.0",
	"git status": "On branch main\nnothing to commit, working tree clean",
	"git log": "f6089a5 Merge branch 'feat/login'\n1b966a5 fix: the login on Safari",
	"a diff":
		"diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-a\n+b",
	"lines a diff adds": "+ pnpm build\n- npm run build",
	"a test run": "running 3 tests\ntest parses_a_path ... ok\ntest result: ok. 3 passed",
	"one test": "test parses_a_path ... ok",
	"a command with its output": "cargo test\nrunning 3 tests\ntest result: ok",
	"npm's errors": "npm ERR! code ELIFECYCLE\nnpm ERR! errno 1",
	"npm's warnings": "npm warn deprecated example@1.0.0: use another",
	"a command that failed": "cargo test failed",
	"make's error": "make: *** [build] Error 2",
	"a shell's error": "zsh: command not found: pnpm",
	"a stack trace": "Error: no such file\n    at open (node:fs:12:3)\n    at main.js:4:1",
	"disk use": "1.2G\t./target\n340M\t./node_modules",
	disks: "/dev/disk3s1  926Gi  812Gi  88Gi  91%  /",
	processes: "node 4242 0.0 1.2 server.js\nPID COMMAND",
	"a port list": "node  4242  *:3000 (LISTEN)",
	"a commit message": "fix: the login on Safari\n\nIt was broken since 2.0.",
	"a commit message that starts with a program": "make the sidebar scroll",
	"a short one": "make changes",
	"a branch": "feat/login",
	"a repo": "example/example-app",
	"a web address": "https://example.com/docs",
	routes: "GET /api/users\nPOST /api/users",
	"routes alone": "/api/users list users\n/api/posts list posts",
	"a slash command": "/compact",
	"a slash command with words": "/release patch",
	"env files": "API_URL=http://localhost:3000\nPORT=8080",
	yaml: "services:\n  web:\n    image: nginx\n    ports: ['80:80']",
	toml: '[package]\nname = "example"\nversion = "0.1.0"',
	"a setting named for a program": "node = 22\npnpm = 12",
	json: '{\n  "name": "example"\n}',
	gitignore: "node_modules/\ndist/\n.env",
	makefile: "build:\n\tcargo build --release",
	dockerfile: "FROM node:22\nWORKDIR /app\nRUN npm ci",
	nginx: "server {\n  listen 80;\n}",
	crontab: "0 5 * * * /usr/local/bin/backup",
	"ssh's config": "Host devbox\n  HostName 192.0.2.7\n  User dev",
	"tmux's config": "set -g mouse on\nset -g status off",
	"vim's config": "set number\nset expandtab",
	typescript: "const a = 1;\nexport const b = a + 1;",
	"an exported type": "export type A = string",
	"an import": 'import { a } from "./a"',
	"a call": "open(path)",
	python: "for name in names:\n    print(name)",
	rust: "let a = find(b)?;",
	php: 'echo "hello";',
	sql: "select * from users where id = 1",
	"a loop in shell": "for f in *.ts; do\n  echo $f\ndone",
	"a diagram": "git push -> CI -> deploy",
	"a diagram with arrows": "git push → CI → deploy",
	"a drawn box": "┌──────┐\n│ maxd │\n└──────┘",
	"a list of commands with what each does":
		"git status      show what changed\ngit commit      record it",
	"commands after dashes": "git status - show what changed",
	"a bullet list": "- pnpm install\n- pnpm build",
	"a numbered list": "1. pnpm install\n2. pnpm build",
	usage: "Usage: example-cli [OPTIONS] <path>",
	"usage of a known program": "git clone [options] <repository>",
	"usage with a prompt": "Usage:\n  $ example-cli <path>",
	"a prompt below prose": "Run this to start it:\n$ pnpm dev",
	"more to fill in": "git commit ...",
	"a sentence": "cd into the folder and run make",
	"a sentence with a stop": "Open the app.",
	"a sentence about a file": "find the file you want to open",
	"a sentence that ends in a command": "go to settings",
	"a question": "code review?",
	headings: "git hooks\ndocker containers\ncargo workspaces",
	phrases: "time tracking\nsort order\nservice worker\nhead office",
	"a prompt for an agent": "make a plan for the login page, then build it",
	prices: "$ 12.00 total\n$ 3.50 tax",
	"a sum with a prompt": "$ x = 5 + 3",
	"words every object has": "constructor\ntoString x",
	"an open quote": 'git commit -m "Fix',
	"an apostrophe": "git doesn't know that branch",
	"a here-document with no end": "cat > a.txt <<EOF\nhello",
	"too many commands": Array.from({ length: 41 }, (_, n) => `echo ${n}`).join("\n"),
	"a whole script": `echo ${"a".repeat(4_000)}`,
};

describe("a block with no language", () => {
	it.each(Object.entries(COMMANDS))("is commands when it's %s", (_, code) => {
		expect(isCommandBlock(code, null)).toBe(true);
		expect(isCommandBlock(`${code}\n`, "")).toBe(true);
	});

	it.each(Object.entries(OTHERS))("isn't commands when it's %s", (_, code) => {
		expect(isCommandBlock(code, null)).toBe(false);
	});

	it("gives only what follows its prompts", () => {
		expect(commandOfBlock(COMMANDS["a prompt with output"]!, null)).toBe(
			"git status --short\npnpm test"
		);
		expect(commandOfBlock("pnpm build\npnpm preview\n", null)).toBe("pnpm build\npnpm preview");
	});
});

describe("a block with a language", () => {
	it("goes by its language alone", () => {
		expect(isCommandBlock("anything at all", "bash")).toBe(true);
		expect(isCommandBlock("pnpm test", "ts")).toBe(false);
		expect(isCommandBlock("pnpm test", "text")).toBe(false);
	});
});

describe("the commands in shell text", () => {
	it("leaves out quoted text, comments and here-documents", () => {
		expect(
			shellCommands("echo 'a b' \"c $(d 'e')\" # f\ncat <<EOF\ng\nEOF\nls $(pwd) `h`")
		).toEqual(['echo "" ""', "cat <", 'ls "" ""']);
	});

	it("joins a command that goes on", () => {
		expect(shellCommands("a \\\n  -b\nc &&\n  d |\n  e")).toEqual(["a -b", "c && d | e"]);
	});
});
