// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The commands run in a real git, through each shell this machine has, in
// throwaway repositories. A push goes to a bare one beside them.

import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChangedFile } from "../bindings";
import {
	BRANCH_MOVED,
	type CommandShell,
	commitCommand,
	pushCommand,
	type PushTarget,
	quoteFor,
	shellOf,
} from "./git-commands";

// Each test starts git a few dozen times, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

// The hook that runs these sets some of git's variables for its own repository.
const env = {
	...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "Dev",
	GIT_AUTHOR_EMAIL: "dev@example.com",
	GIT_COMMITTER_NAME: "Dev",
	GIT_COMMITTER_EMAIL: "dev@example.com",
};

const has = (program: string) => spawnSync(program, ["-c", "exit 0"], { env }).status === 0;
const SHELLS = ["sh", "bash", "dash", "zsh", "fish"].filter(has);
const PWSH = has("pwsh");
// What maxd puts after a command for PowerShell, which must leave its own exit code alone.
const PWSH_END = `
if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }`;

let temp: string;
let root: string;

const git = (...args: string[]): string =>
	execFileSync("git", ["-C", root, ...args], { env, encoding: "utf8", stdio: "pipe" });
const write = (path: string, text: string) => {
	mkdirSync(join(root, path, ".."), { recursive: true });
	writeFileSync(join(root, path), text);
};
const run = (command: string, shell = "sh") => {
	// The way maxd starts a fresh shell, and not in the checkout, since one
	// may start elsewhere. An empty home keeps your own startup files out.
	const args = shell === "pwsh" ? ["-NoLogo", "-Command", command + PWSH_END] : ["-ilc", command];
	const ran = spawnSync(shell, args, {
		env: { ...env, HOME: temp },
		cwd: temp,
		encoding: "utf8",
	});
	return { code: ran.status, said: ran.stdout + ran.stderr };
};

const file = (path: string, over: Partial<ChangedFile> = {}): ChangedFile => ({
	path,
	from: null,
	status: "modified",
	additions: 1,
	deletions: 1,
	binary: false,
	untracked: false,
	conflict: false,
	stamp: "s1",
	...over,
});

const commit = (
	files: ChangedFile[],
	picked: readonly string[],
	message = "A message",
	shell: CommandShell = "sh",
	branch: string | null = "main"
): string => {
	const made = commitCommand(shell, {
		changes: { root, branch, files, files_total: files.length },
		picked: new Set(picked),
		message,
	});
	if (!("command" in made)) throw new Error("too long");
	return made.command;
};

/** The last commit's files, each with how it changed. */
const committed = () =>
	git("-c", "core.quotePath=false", "show", "--format=", "--name-status", "-M", "HEAD")
		.trim()
		.split("\n")
		.map((line) => line.replace(/\t/g, " "));
const status = () =>
	git("-c", "core.quotePath=false", "status", "--short").split("\n").filter(Boolean);
const lines = (name: string) => Array.from({ length: 12 }, (_, i) => `${name} ${i}\n`).join("");

beforeEach(() => {
	temp = realpathSync(mkdtempSync(join(tmpdir(), "maxhq-commit-")));
	root = join(temp, "it's a $repo");
	mkdirSync(root);
	git("init", "-q", "-b", "main");
	for (const name of ["edited", "gone", "staged", "old name", "kept"]) write(name, lines(name));
	git("add", "-A");
	git("commit", "-qm", "First");
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

describe("a commit of some files", () => {
	it("takes them as they are on disk, and leaves the rest as it was", () => {
		write("edited", "on disk\n");
		rmSync(join(root, "gone"));
		renameSync(join(root, "old name"), join(root, "new name"));
		write("new one", "new\n");
		write("not this one", "new\n");
		write("staged", "staged\n");
		git("add", "staged");
		write("staged", "staged, then changed\n");
		write("kept", "the index\n");
		git("add", "kept");
		write("kept", "the disk\n");
		const files = [
			file("edited"),
			file("gone", { status: "removed", stamp: null }),
			file("kept"),
			file("new name", { status: "renamed", from: "old name", untracked: true }),
			file("new one", { status: "added", untracked: true }),
			file("not this one", { status: "added", untracked: true }),
			file("staged"),
		];
		const ran = run(commit(files, ["edited", "gone", "kept", "new name", "new one"]));
		expect(ran).toMatchObject({ code: 0 });
		expect(committed()).toEqual([
			"M edited",
			"D gone",
			"M kept",
			"R100 old name new name",
			"A new one",
		]);
		expect(git("show", "HEAD:kept")).toBe("the disk\n");
		expect(status()).toEqual(["MM staged", '?? "not this one"']);
		expect(git("show", ":staged")).toBe("staged\n");
	});

	it("leaves the file a copy came from out", () => {
		write("kept", "changed too\n");
		write("a copy", lines("kept"));
		const files = [
			file("a copy", { status: "copied", from: "kept", untracked: true }),
			file("kept"),
		];
		expect(run(commit(files, ["a copy"])).code).toBe(0);
		expect(committed()).toEqual(["A a copy"]);
		expect(status()).toEqual([" M kept"]);
	});

	it("takes paths as names and not as patterns", () => {
		for (const name of [
			"*.ts",
			"a.ts",
			":(top)x",
			"-dash",
			"back\\slash",
			"q'uote\"s",
			"naïve",
		])
			write(name, "new\n");
		const picked = ["*.ts", ":(top)x", "-dash", "back\\slash", "q'uote\"s", "naïve"];
		const files = [...picked, "a.ts"].map((name) =>
			file(name, { status: "added", untracked: true })
		);
		expect(run(commit(files, picked))).toMatchObject({ code: 0 });
		expect(status()).toEqual(["?? a.ts"]);
	});

	it("is refused in a merge, with git's words", () => {
		git("switch", "-qc", "other");
		write("edited", "theirs\n");
		git("commit", "-qam", "Theirs");
		git("switch", "-q", "main");
		write("edited", "ours\n");
		git("commit", "-qam", "Ours");
		spawnSync("git", ["-C", root, "merge", "other"], { env });
		write("kept", "mine\n");
		const files = [file("edited", { conflict: true }), file("kept")];
		const ran = run(commit(files, ["edited", "kept"]));
		expect(ran.code).not.toBe(0);
		expect(ran.said).toContain("cannot do a partial commit during a merge");
		// The file in conflict stays one.
		expect(git("ls-files", "--unmerged")).not.toBe("");
	});

	it("says so when a hook refuses it", () => {
		const hook = join(root, ".git/hooks/pre-commit");
		mkdirSync(join(hook, ".."), { recursive: true });
		writeFileSync(hook, "#!/bin/sh\necho 'lint failed'\nexit 3\n");
		chmodSync(hook, 0o755);
		write("edited", "x\n");
		write("kept", "x\n");
		const ran = run(commit([file("edited"), file("kept")], ["edited"]));
		expect(ran.code).toBe(1);
		expect(ran.said).toContain("lint failed");
		expect(git("log", "--format=%s").trim()).toBe("First");
	});
});

describe("a commit of everything", () => {
	it("takes new files by name, and no repository in a folder git doesn't track", () => {
		write("edited", "x\n");
		write("new one", "new\n");
		// Staged and then put back on disk: there's no change to list.
		write("kept", "staged\n");
		git("add", "kept");
		write("kept", lines("kept"));
		mkdirSync(join(root, "nested"));
		execFileSync("git", ["-C", join(root, "nested"), "init", "-q"], { env });
		execFileSync("git", ["-C", join(root, "nested"), "commit", "-qm", "n", "--allow-empty"], {
			env,
		});
		const files = [file("edited"), file("new one", { status: "added", untracked: true })];
		expect(run(commit(files, ["edited", "new one"]))).toMatchObject({ code: 0 });
		expect(committed()).toEqual(["M edited", "A new one"]);
		expect(status()).toEqual(["?? nested/"]);
	});

	it("finishes a merge whose conflicts are gone", () => {
		git("switch", "-qc", "other");
		write("edited", "theirs\n");
		git("commit", "-qam", "Theirs");
		git("switch", "-q", "main");
		write("edited", "ours\n");
		git("commit", "-qam", "Ours");
		spawnSync("git", ["-C", root, "merge", "other"], { env });
		write("edited", "both\n");
		git("add", "edited");
		expect(run(commit([file("edited")], ["edited"], "Merge"))).toMatchObject({ code: 0 });
		expect(git("log", "-1", "--format=%P").trim().split(" ")).toHaveLength(2);
	});

	it("makes a repository's first commit", () => {
		root = join(temp, "fresh");
		mkdirSync(root);
		git("init", "-q", "-b", "main");
		write("a", "a\n");
		write("b", "b\n");
		const files = ["a", "b"].map((name) => file(name, { status: "added", untracked: true }));
		expect(run(commit(files, ["a"])).code).toBe(0);
		expect(status()).toEqual(["?? b"]);
		expect(run(commit([files[1]!], ["b"])).code).toBe(0);
		expect(status()).toEqual([]);
	});

	it("names no file once the names get too long, and says so for a part", () => {
		const files = Array.from({ length: 2_000 }, (_, i) =>
			file(`packages/some/long/folder/with-a-name/file-number-${i}.ts`, {
				status: "added",
				untracked: true,
			})
		);
		const all = files.map(({ path }) => path);
		expect(commit(files, all)).toMatch(/ add -A && git .* commit -m 'A message' \S+$/);
		const part = {
			changes: { root, branch: "main", files, files_total: files.length },
			picked: new Set(all.slice(1)),
			message: "Part",
		};
		expect(commitCommand("sh", part)).toEqual({ tooLong: true });
	});

	it("takes the files past the end of a list that's cut short", () => {
		const made = commitCommand("sh", {
			changes: { root, branch: "main", files: [file("edited")], files_total: 2_500 },
			picked: new Set(["edited"]),
			message: "All of it",
		});
		expect(made).toMatchObject({ command: expect.stringContaining(" add -A ") });
	});

	it("is never made with nothing picked, which would commit what's staged", () => {
		expect(() => commit([file("edited")], [])).toThrow();
		expect(() => commit([file("edited", { conflict: true })], ["edited"])).toThrow();
	});
});

describe("a commit once another branch is checked out", () => {
	const files = () => [file("edited"), file("kept")];
	const tip = () => git("rev-parse", "HEAD").trim();

	it.each(SHELLS)("stops before it takes anything, through %s", (shell) => {
		write("edited", "x\n");
		const before = tip();
		git("switch", "-qc", "fix/new");
		for (const picked of [["edited"], ["edited", "kept"]])
			expect(run(commit(files(), picked), shell).code).toBe(BRANCH_MOVED);
		expect(tip()).toBe(before);
		expect(status()).toEqual([" M edited"]);
		git("switch", "-q", "main");
		expect(run(commit(files(), ["edited"]), shell)).toMatchObject({ code: 0 });
	});

	it("stops when the branch got another name, or none is checked out", () => {
		write("edited", "x\n");
		git("branch", "-m", "main", "renamed");
		expect(run(commit(files(), ["edited"])).code).toBe(BRANCH_MOVED);
		git("switch", "-q", "--detach");
		expect(run(commit(files(), ["edited"])).code).toBe(BRANCH_MOVED);
		expect(status()).toEqual([" M edited"]);
	});

	it.each(SHELLS)("goes on no branch when there was none, through %s", (shell) => {
		write("edited", "x\n");
		const loose = commit(files(), ["edited"], "Loose", "sh", null);
		expect(run(loose, shell).code).toBe(BRANCH_MOVED);
		expect(status()).toEqual([" M edited"]);
		git("switch", "-q", "--detach");
		expect(run(loose, shell)).toMatchObject({ code: 0 });
		expect(git("log", "-1", "--format=%s").trim()).toBe("Loose");
	});

	it("knows a branch whatever its name holds, and one a tag shares its name with", () => {
		for (const name of ["it's-ünïcode/$x", "+plus", "tagged"]) {
			git("switch", "-qc", name);
			if (name === "tagged") git("tag", name);
			write("edited", `${name}\n`);
			// What maxd reads as the branch's name.
			const branch = git("symbolic-ref", "--quiet", "--short", "HEAD").trim();
			const made = commit(files(), ["edited"], "x", "sh", branch);
			expect(run(made)).toMatchObject({ code: 0 });
		}
	});

	it.skipIf(!PWSH)("stops in PowerShell too", () => {
		write("edited", "x\n");
		const loose = commit(files(), ["edited"], "x", "powershell", null);
		const named = commit(files(), ["edited"], "x", "powershell", "fix/ünï");
		expect(run(loose, "pwsh").code).toBe(BRANCH_MOVED);
		expect(run(named, "pwsh").code).toBe(BRANCH_MOVED);
		expect(status()).toEqual([" M edited"]);
		git("switch", "-qc", "fix/ünï");
		expect(run(named, "pwsh")).toMatchObject({ code: 0 });
	});
});

const HARD = [
	'-fix: it\'s $HOME, "quoted" and `whoami`',
	"",
	"# not a comment",
	"100% !! \\n \\ ' \\' $(exit 1) ${x} *? ~ <a> | & ;",
	"	a tab, ‘curly’ quotes, é and 🙂",
].join("\n");

describe("a message with everything in it", () => {
	it.each(SHELLS)("arrives unchanged through %s", (shell) => {
		write("edited", "x\n");
		write("kept", "x\n");
		const files = [file("edited"), file("kept")];
		expect(run(commit(files, ["edited"], HARD), shell)).toMatchObject({ code: 0 });
		expect(git("log", "-1", "--format=%B").trimEnd()).toBe(HARD);
		expect(run(commit(files.slice(1), ["kept"], "\\"), shell)).toMatchObject({ code: 0 });
		expect(git("log", "-1", "--format=%B").trimEnd()).toBe("\\");
	});

	it("gets the line breaks git knows", () => {
		write("edited", "x\n");
		expect(run(commit([file("edited")], ["edited"], "One\r\n\r\nTwo\r\n")).code).toBe(0);
		expect(git("log", "-1", "--format=%B").trimEnd()).toBe("One\n\nTwo");
	});

	it.skipIf(!PWSH)("arrives unchanged through PowerShell", () => {
		write("it's new", "x\n");
		write("edited", "x\n");
		write("kept", "x\n");
		const files = [
			file("edited"),
			file("it's new", { status: "added", untracked: true }),
			file("kept"),
		];
		const command = commit(files, ["edited", "it's new"], HARD, "powershell");
		expect(run(command, "pwsh")).toMatchObject({ code: 0 });
		expect(git("log", "-1", "--format=%B").trimEnd()).toBe(HARD);
		expect(committed()).toEqual(["M edited", "A it's new"]);
		expect(status()).toEqual([" M kept"]);
		// PowerShell reads these as sums or as nothing it knows when they're bare.
		for (const message of ["Fix", "2026-12-25", "007", "1kb", "-5"]) {
			write("edited", `${message}\n`);
			const ran = run(
				commit([file("edited"), file("kept")], ["edited"], message, "powershell"),
				"pwsh"
			);
			expect(ran).toMatchObject({ code: 0 });
			expect(git("log", "-1", "--format=%B").trimEnd()).toBe(message);
		}
		// It splits a bare word with a dash before a dot in two.
		write("-dash.ts", "x\n");
		const dashed = [file("-dash.ts", { status: "added", untracked: true }), file("kept")];
		expect(run(commit(dashed, ["-dash.ts"], "x", "powershell"), "pwsh")).toMatchObject({
			code: 0,
		});
		expect(committed()).toEqual(["A -dash.ts"]);
		// Git Bash's command stops PowerShell before it runs any of it.
		expect(run(commit([file("kept")], ["kept"], "x", "git_bash"), "pwsh").code).not.toBe(0);
		expect(status()).toEqual([" M kept"]);
	});
});

describe("on Windows", () => {
	it("picks the shell the device would", () => {
		expect(shellOf(false, "pwsh")).toBe("sh");
		expect(shellOf(true, "auto")).toBe("git_bash");
		expect(shellOf(true, "pwsh")).toBe("powershell");
		expect(shellOf(true, "power_shell")).toBe("powershell");
	});

	it("writes a message to a file for PowerShell, and doubles its quotes", () => {
		expect(quoteFor("powershell", "it's ‘so’")).toBe("'it''s ‘‘so’’'");
		const command = commit([file("a b")], ["a b"], 'Say "hi"', "powershell");
		expect(command).toContain(`WriteAllText($m, 'Say "hi"')`);
		const word = commit([file("-a.ts")], ["-a.ts"], "Fix", "powershell");
		expect(word).toContain("WriteAllText($m, 'Fix')");
		expect(quoteFor("powershell", "-a.ts")).toBe("'-a.ts'");
		expect(quoteFor("powershell", "src/a.ts")).toBe("src/a.ts");
		expect(command).not.toContain("&&");
	});

	it("gives Git Bash a folder with slashes", () => {
		const made = commitCommand("git_bash", {
			changes: {
				root: "C:\\code\\my app",
				branch: "main",
				files: [file("a")],
				files_total: 1,
			},
			picked: new Set(["a"]),
			message: "x",
		});
		expect(made).toMatchObject({ command: expect.stringContaining("-C 'C:/code/my app'") });
	});

	it.skipIf(!SHELLS.includes("bash"))("runs none of a command meant for another shell", () => {
		write("edited", "x\n");
		const command = commit([file("edited")], ["edited"], "x", "powershell");
		expect(run(command, "bash").code).not.toBe(0);
		expect(status()).toEqual([" M edited"]);
		expect(run(commit([file("edited")], ["edited"], "x", "git_bash"), "bash").code).toBe(0);
		expect(status()).toEqual([]);
	});
});

describe("a push", () => {
	let bare: string;
	const tipOf = (branch: string) =>
		spawnSync("git", ["-C", bare, "rev-parse", "--verify", "-q", `refs/heads/${branch}`], {
			env,
			encoding: "utf8",
		}).stdout.trim();
	const push = (target: PushTarget) => run(pushCommand("sh", root, target));

	beforeEach(() => {
		bare = join(temp, "remote.git");
		execFileSync("git", ["init", "-q", "--bare", bare], { env });
		git("remote", "add", "origin", bare);
		git("push", "-q", "origin", "main");
		git("switch", "-qc", "fix/login", "--track", "origin/main");
		write("edited", "x\n");
		git("commit", "-qam", "Fix");
	});

	it("sets a branch up under its own name, and moves no other", () => {
		const main = tipOf("main");
		const target = { remote: "origin", branch: "fix/login", to: "fix/login", follow: true };
		expect(push(target)).toMatchObject({ code: 0 });
		expect(tipOf("fix/login")).toBe(git("rev-parse", "HEAD").trim());
		expect(tipOf("main")).toBe(main);
		expect(git("rev-parse", "--abbrev-ref", "@{u}").trim()).toBe("origin/fix/login");
	});

	it("goes to another name when the branch follows one", () => {
		const target = { remote: "origin", branch: "fix/login", to: "dev/login", follow: false };
		expect(push(target)).toMatchObject({ code: 0 });
		expect(tipOf("dev/login")).toBe(git("rev-parse", "HEAD").trim());
		expect(tipOf("fix/login")).toBe("");
	});

	it("is refused when the remote has commits the branch doesn't", () => {
		const target = { remote: "origin", branch: "fix/login", to: "fix/login", follow: false };
		expect(push(target).code).toBe(0);
		const theirs = tipOf("fix/login");
		git("commit", "-q", "--amend", "-m", "Rewritten");
		const ran = push(target);
		expect(ran.code).not.toBe(0);
		expect(ran.said).toContain("rejected");
		expect(tipOf("fix/login")).toBe(theirs);
	});

	it("stops once another branch is checked out", () => {
		git("switch", "-qc", "fix/new");
		const target = { remote: "origin", branch: "fix/login", to: "fix/login", follow: true };
		expect(push(target).code).toBe(BRANCH_MOVED);
		expect(tipOf("fix/login")).toBe("");
	});

	it("never forces, even for a branch whose name starts with a plus", () => {
		expect(
			pushCommand("sh", "/r", { remote: "origin", branch: "+x", to: "+x", follow: false })
		).toMatch(/; git -C \/r push origin refs\/heads\/\+x:refs\/heads\/\+x$/);
		expect(existsSync(bare)).toBe(true);
		expect(readFileSync(join(bare, "HEAD"), "utf8")).toContain("refs/heads/");
	});
});
