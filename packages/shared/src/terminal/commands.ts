// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether a code block with no language holds commands to run. Agents
// leave the language off about a quarter of their command blocks, and they
// leave it off output, file lists, diagrams, config and prose too. So a
// block counts only when every line in it reads as a command, and anything
// in doubt doesn't: a Run button that's missing costs a copy, and one on a
// build's output makes no sense. A `$ ` prompt says a command follows, so
// there any program counts. Without one, each command starts with a program
// this file knows, or with a path to a script.

/** The longest block looked at, in characters. A longer one is a file. */
const MOST_TEXT = 4_000;

/** The most commands a block may hold. */
const MOST_COMMANDS = 40;

/** What stands in for quoted text and `$(…)` while a line is looked at. */
const QUOTED = '""';

/** The words of a list, one program or word each. */
export const words = (list: string): ReadonlySet<string> => new Set(list.trim().split(/\s+/));

/** Programs that make a command with whatever follows them. */
const PROGRAMS = words(`
	7z adb agent-device ansible ansible-playbook aws az base64 bunx bzip2 caddy cd certbot chgrp
	chmod chown clang cloudflared cmake codesign cp createdb ctest curl dd df diskutil dnf doctl
	dotnet du eas echo ffmpeg ffprobe firebase flatpak flyctl g++ gcc gcloud gpg gradle grep gunzip
	gzip hdiutil heroku htop ifconfig initdb ip iptables jj journalctl killall launchctl ldd ln ls
	lsblk lsof mdfind mise mkdir mongosh mv mvn mysql nc netlify netstat nix-build nix-env nix-shell
	nixos-rebuild nmap npx nslookup nvim nvm openssl osascript pacman pg_dump pg_restore pgrep ping
	pipx pkill plutil pnpm pnpx printf psql pulumi rclone redis-cli rg rm rmdir rsync rustc rustfmt
	scp sed sftp sha256sum shasum shellcheck sqlite3 ssh ssh-add ssh-copy-id ssh-keygen strace
	supabase sysctl tar tsx umount uname unzip uv uvicorn uvx vercel vim wasm-pack wget winget
	wrangler xattr xcode-select xcodebuild xcrun yarn yum zip
`);

/** Commands people type with nothing after them. */
const ALONE = words(`
	claude codex df htop ls make pwd pytest tsc uptime vitest whoami yarn
`);

// What follows a program whose name is a word too: a flag, a path, a file,
// a variable, a glob, quoted text, a number or a redirect.
const SHAPED = /^(?:[-.~$"<]|\d+(?: |$)|>>? ?\S*[./])|^\S*[/*=]|^\S*\w\.\w/;

/** Programs that are words, or that start a heading such as "eslint rules". */
const SHAPED_ONLY = words(`
	. awk bash bat cat cursor-agent cut deno diff dig emacs eslint fish head host java javac jest jq
	less mount more mypy nano ninja node patch perl php prettier ps python python3 pytest ruby
	screen sh shutdown sleep sort source split ss stat strings swiftc tail tee timeout touch tree
	tsc uniq wc xargs yq zcat zsh zstd
`);

// One of a program's own subcommands, or a flag, quoted text or a variable.
const oneOf = (list: string): RegExp =>
	new RegExp(`^(?:(?:${list.trim().split(/\s+/).join("|")})(?: |$)|[-"$<])`);

// The targets most projects give a makefile. Any other has a dash, a
// slash, a dot or a flag in it, since "make changes" is how people write.
const TARGET =
	/^(?:(?:all|build|check|clean|ci|deploy|dev|dist|docs|fmt|format|help|install|lint|release|run|serve|setup|start|stop|test|up)(?: |$)|-|\S*[\w][-./:=]\w)/;

/** Programs that take only what their pattern fits. */
const FOLLOWED: ReadonlyMap<string, RegExp> = new Map(
	Object.entries({
		git: oneOf(`add am apply archive bisect blame branch bundle cat-file check-ignore checkout
		cherry-pick clean clone commit config describe diff diff-tree fetch for-each-ref
		format-patch fsck gc grep init lfs log ls-files ls-remote ls-tree maintenance merge
		merge-base mv notes pull push range-diff rebase reflog remote reset restore rev-list
		rev-parse revert rm shortlog show show-ref sparse-checkout stash status submodule switch
		symbolic-ref tag update-index update-ref worktree`),
		gh: oneOf(`alias api attestation auth browse cache codespace config extension gist issue label
		org pr project release repo ruleset run search secret ssh-key status variable workflow`),
		glab: oneOf("api auth ci issue label mr release repo runner snippet variable"),
		cargo: oneOf(`\\+\\S+ add audit bench binstall build check clean clippy deny doc expand fetch fix
		fmt generate init install llvm-cov login metadata miri new nextest owner package publish
		remove run search tauri test tree uninstall update vendor watch xtask yank`),
		rustup: oneOf("component default doc override run self show target toolchain update which"),
		npm: oneOf(`access add audit cache ci config create dedupe dist-tag exec explain i init install
		link list login logout ls outdated pack ping pkg prune publish rebuild remove rm root run
		run-script start stop t test un uninstall unlink unpublish update version view whoami`),
		docker: oneOf(`attach build builder buildx commit compose container context cp create diff exec
		export history image images import info inspect kill load login logout logs manifest
		network pause plugin port ps pull push rename restart rm rmi run save scout search start
		stats stop swarm system tag top unpause update volume wait`),
		"docker-compose": oneOf("build config down exec logs ps pull push restart rm run stop up"),
		podman: oneOf(`build compose container exec generate image images inspect kill kube login logs
		machine network pod ps pull push restart rm rmi run start stop system volume`),
		incus: oneOf(`config copy delete exec export file image info launch list ls move network profile
		project publish remote restart shell snapshot start stop storage`),
		brew: oneOf(`autoremove bundle cask cleanup config deps doctor fetch info install leaves link
		list ls outdated pin reinstall search services tap uninstall unlink untap update upgrade
		uses`),
		apt: oneOf("autoremove install list purge remove search show update upgrade"),
		"apt-get": oneOf("autoremove clean install purge remove update upgrade"),
		apk: oneOf("add del info search update upgrade"),
		snap: oneOf("install list refresh remove"),
		kubectl: oneOf(`annotate api-resources apply auth autoscale certificate cluster-info config
		cordon cp create debug delete describe diff drain edit events exec explain expose get
		kustomize label logs patch port-forward proxy replace rollout run scale set taint top
		uncordon version wait`),
		minikube: oneOf("addons dashboard delete ip service ssh start status stop tunnel"),
		helm: oneOf(`create dependency get history install lint list package pull push registry repo
		rollback search show status template test uninstall upgrade`),
		terraform: oneOf(`apply console destroy fmt force-unlock get graph import init output plan
		providers refresh show state taint test validate workspace`),
		tofu: oneOf("apply destroy fmt import init output plan show state test validate workspace"),
		systemctl:
			oneOf(`cat daemon-reload disable edit enable is-active is-enabled kill list-timers
		list-unit-files list-units mask poweroff reboot reload restart show start status stop
		suspend unmask`),
		tailscale:
			oneOf(`bugreport cert debug down file funnel ip login logout netcheck ping serve set
		ssh status switch up update version whois`),
		tmux: oneOf(`a attach attach-session capture-pane detach kill-server kill-session list-sessions
		ls new new-session new-window send-keys split-window`),
		nix: oneOf(`build develop eval flake fmt log path-info profile repl run search shell store
		upgrade-nix`),
		go: oneOf("build clean doc env fmt generate get install list mod run test tool vet work"),
		swift: oneOf("build package run test"),
		bun: oneOf(
			"\\S+\\.\\w+ add build create dev i init install pm remove run start test update x"
		),
		vite: oneOf("build dev optimize preview serve"),
		vitest: oneOf("bench dev list related run watch \\S*[./]\\S*"),
		next: oneOf("build dev lint start"),
		turbo: oneOf("build dev lint prune run test"),
		nx: oneOf("affected build graph lint run run-many serve test"),
		expo: oneOf("customize doctor export install lint login prebuild run start"),
		fastlane: oneOf("action android beta deliver gym init ios lanes match pilot release scan"),
		pod: oneOf("deintegrate init install lib outdated repo spec update"),
		ruff: oneOf("check clean format rule server"),
		pip: oneOf("check download freeze install list show uninstall"),
		pip3: oneOf("check download freeze install list show uninstall"),
		poetry: oneOf(
			"add build check config env init install lock new publish remove run show update"
		),
		conda: oneOf("activate create deactivate env install list remove run update"),
		gem: oneOf("build install list push uninstall update"),
		bundle: oneOf("add config exec install lock outdated update"),
		rails: oneOf("console db:\\S+ destroy dbconsole generate new routes runner server test"),
		composer: oneOf("dump-autoload install remove require run update"),
		ollama: oneOf("create list ls ps pull push rm run serve show stop"),
		tart: oneOf("clone create delete exec get ip list login prune pull push run set stop"),
		claude: oneOf("agents auth config doctor install mcp plugin setup-token update"),
		codex: oneOf("apply cloud exec login logout mcp resume"),
		maxd: oneOf("connect guest host proxy run service status tools update"),
		defaults: oneOf("delete export find import read write"),
		security: /^[a-z]+-[a-z-]+(?: |$)/,
		crontab: /^-[elr](?: |$)/,
		make: TARGET,
		just: TARGET,
		export: /^[A-Za-z_]\w*=/,
		unset: /^[A-Z_][A-Z0-9_]*(?: |$)/,
		alias: /^[\w.-]+=/,
		// `set -g` is a setting in a terminal multiplexer's own file.
		set: /^[-+](?:[eux]+|o|[eux]+o)(?: |$)/,
		kill: /^(?:-|\d|%|\$|")/,
		env: /^(?:-|[A-Za-z_]\w*=)/,
		open: /^(?:[-.~"]|https?:)|^\S*\/|^\S+\.\w+$/,
		code: /^[-.~"]|^\S*\/|^\S+\.\w+$/,
		cursor: /^[-.~"]|^\S*\/|^\S+\.\w+$/,
		say: /^[-"]/,
		find: /^[.~/$"-]|^\S+ -/,
		watch: /^[-"]/,
	})
);

/** What runs another command, after its own flags. */
export const WRAPPERS = words("command doas exec nice nohup sudo time");

// Words a sentence has and a command, outside its quotes, doesn't.
const PROSE = words(`
	a also an and are as because been before but by can could did does exited failed fails for from
	had has have how if in into is it its must not of or our passed returned should so succeeded
	than that the their them then there these they this those to was we were when will with works
	would you your
`);

const SCRIPT = /\.(?:sh|bash|zsh|fish|command|ps1)$/;
/** Scripts a project keeps at its top, which run with nothing after them. */
const TOP_SCRIPT =
	/^\.\/(?:gradlew|mvnw|configure|bootstrap|build|dev|install|run|setup|start|test)$/;
const IN_BIN = /(?:^|\/)(?:bin|sbin|libexec)\/[\w.+-]+$/;
const ASSIGNMENT = /^[A-Za-z_]\w*=\S*$/;

/**
 * The commands in shell text, each with its quoted text, `$(…)` and
 * comments taken out, or null when it doesn't read as shell: a quote or a
 * here-document that never ends, a `)` too many, or a line that ends in
 * `;` as code does.
 */
export const shellCommands = (text: string): string[] | null => {
	const commands: string[] = [];
	let line = "";
	// The here-documents whose text starts on the next line.
	const documents: string[] = [];
	const end = () => {
		if (line.trim() !== "") commands.push(line.trim());
		line = "";
	};
	let at = 0;
	// Past a quoted run or a `$(…)` that opens at `at`, or false when it
	// never ends.
	const skipQuoted = (): boolean => {
		const quote = text[at];
		for (at++; at < text.length; at++) {
			if (text[at] === "\\" && quote !== "'") at++;
			else if (text[at] === quote) return true;
		}
		return false;
	};
	const skipSubshell = (): boolean => {
		let depth = 0;
		for (at++; at < text.length; at++) {
			const c = text[at];
			if (c === "\\") at++;
			else if (c === "'" || c === '"') {
				if (!skipQuoted()) return false;
			} else if (c === "(") depth++;
			else if (c === ")" && --depth === 0) return true;
		}
		return false;
	};
	const skipBlank = () => {
		while (text[at + 1] === " " || text[at + 1] === "\t") at++;
	};
	for (; at < text.length; at++) {
		const c = text[at]!;
		if (c === "\\") {
			if (text[at + 1] === "\n") {
				at++;
				line = `${line.trimEnd()} `;
				skipBlank();
			} else {
				line += "_";
				at++;
			}
		} else if (c === "'" || c === '"' || c === "`") {
			if (!skipQuoted()) return null;
			line += QUOTED;
		} else if ((c === "$" || c === "<" || c === ">") && text[at + 1] === "(") {
			if (!skipSubshell()) return null;
			line += QUOTED;
		} else if (c === "(" || c === ")") {
			return null;
		} else if (c === "#" && /(?:^|\s)$/.test(line)) {
			while (at + 1 < text.length && text[at + 1] !== "\n") at++;
		} else if (c === "<" && text[at + 1] === "<" && text[at + 2] !== "<") {
			const opening = /^<<-?\s*(["']?)([A-Za-z_]\w*)\1/.exec(text.slice(at, at + 80));
			if (!opening) return null;
			documents.push(opening[2]!);
			at += opening[0].length - 1;
			line += "<";
		} else if (c === "\n") {
			const before = line.trimEnd();
			if (before.endsWith(";")) return null;
			if (/(?:&&|\|)$/.test(before)) {
				line = `${before} `;
				skipBlank();
				continue;
			}
			end();
			for (let name = documents.shift(); name !== undefined; name = documents.shift()) {
				const close = new RegExp(`^[ \\t]*${name}[ \\t]*$`, "m");
				const found = close.exec(text.slice(at + 1));
				if (!found) return null;
				at += 1 + found.index + found[0].length;
			}
		} else {
			line += c;
		}
	}
	if (documents.length > 0 || line.trimEnd().endsWith(";")) return null;
	end();
	return commands;
};

/** Whether a command's words read as output, usage, a table, code or a sentence instead. */
const notACommand = (command: string): boolean => {
	const [, second = "", third = ""] = command.split(" ");
	const last = command.slice(command.lastIndexOf(" ") + 1);
	return (
		// Arrows, rules, bullets and typed quotes, as diagrams and prose have.
		/[^\x20-\x7e]/.test(command) ||
		// Columns, as a table or a list of commands with what each does.
		/\S {2,}\S/.test(command) ||
		// A description after a dash, a setting, an arrow, a `[OPTION]` or a `...`.
		/ --? [A-Z]| - [a-z]| (?:=|:=|\+=|=>|->|-->|==>|\.\.\.|\$)(?: |$)| \[/.test(command) ||
		/[{,:!?]$/.test(command) ||
		// A sentence's full stop, which a path such as `..` isn't.
		(/[A-Za-z]\.$/.test(last) && command.includes(" ")) ||
		// `node 22.1.0` and `git version 2.43.0` say what's installed.
		/^v?\d+(?:\.\d+)+\S*$/.test(second) ||
		(second === "version" && /^v?\d/.test(third)) ||
		/^(?:ERR!|WARN|warn|error|warning|fatal|notice)[:!]?$/.test(second) ||
		command.split(" ").some((word, i) => i > 0 && PROSE.has(word.toLowerCase()))
	);
};

const isProgram = (name: string): boolean =>
	PROGRAMS.has(name) || SHAPED_ONLY.has(name) || FOLLOWED.has(name);

/** Whether a command starts with a program this file knows, or a path to a script. */
const isKnown = (parts: readonly string[]): boolean => {
	const [first = ""] = parts;
	const rest = parts.slice(1).join(" ");
	if (WRAPPERS.has(first)) {
		const at = parts.findIndex((part, i) => i > 0 && !part.startsWith("-"));
		return at > 0 && isKnown(parts.slice(at));
	}
	if (first.includes("/")) {
		if (!/^[\w./~+@-]+$/.test(first)) return false;
		// A file list is paths too, so a path with nothing after it has to
		// name a script from here or from home.
		if (rest === "")
			return TOP_SCRIPT.test(first) || (/^(?:\.{1,2}|~)\//.test(first) && SCRIPT.test(first));
		return (
			SCRIPT.test(first) ||
			IN_BIN.test(first) ||
			(/^\.{1,2}\//.test(first) && !/\.\w+$/.test(first))
		);
	}
	if (rest === "") return ALONE.has(first);
	if (first === "which") return isProgram(rest);
	const follows = FOLLOWED.get(first) ?? (SHAPED_ONLY.has(first) ? SHAPED : null);
	return follows ? follows.test(rest) : PROGRAMS.has(first);
};

/** A command without the variables set for it, such as `CI=1` before `pnpm test`. */
export const withoutVariables = (command: string): string[] => {
	const parts = command.split(" ");
	const first = parts.findIndex((part) => !ASSIGNMENT.test(part));
	return first < 0 ? [] : parts.slice(first);
};

/** A `$ ` prompt at the start of a line. */
export const PROMPT = /^\s*\$ /;

/**
 * Whether a block with no language holds commands and nothing else, as far
 * as its text can say. `prompted` is the block's commands when it has
 * prompts, without the output between them.
 */
export const readsAsCommands = (code: string, prompted: string): boolean => {
	if (code.length > MOST_TEXT) return false;
	const lines = code.split("\n").filter((line) => line.trim() !== "");
	// Help and prose show a prompt further down. A session starts with one.
	const first = lines.find((line) => !line.trimStart().startsWith("#"));
	if (first === undefined) return false;
	const session = PROMPT.test(first);
	if (!session && lines.some((line) => PROMPT.test(line))) return false;
	const commands = shellCommands(session ? prompted : code);
	if (!commands || commands.length > MOST_COMMANDS || commands.some(notACommand)) return false;
	const run = commands.map(withoutVariables).filter((parts) => parts.length > 0);
	if (run.length === 0) return false;
	if (session) return run.every(([program = ""]) => /^[A-Za-z_.~/][\w.~/+@-]*$/.test(program));
	// Names on their own lines are a list, of tools or of files.
	if (run.length > 1 && run.every((parts) => parts.length === 1)) return false;
	return run.every(isKnown);
};
