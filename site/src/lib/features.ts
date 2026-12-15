// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { Translate } from "./i18n";

/** Where a feature works, when it isn't everywhere. */
export type Tag = "desktop" | "phone" | "macos" | "windows";

export type Feature = { title: string; body: string; tags?: Tag[] };

/**
 * One area of the app: its anchor on the page, a sentence about it, its
 * features, and the guide page that covers it (a file in guide/, without .md).
 */
export type Area = { id: string; title: string; lede: string; guide: string; items: Feature[] };

/**
 * Every feature the app has on dev, grouped as the guide groups them. Each
 * string is a t() call of its own, so the translation check finds it.
 */
export const featureAreas = (t: Translate): Area[] => [
	{
		id: "agents",
		title: t("Agents"),
		lede: t("Start agents on any device and keep track of all of them from one window."),
		guide: "agents-composer",
		items: [
			{
				title: t("Every kind of agent"),
				body: t(
					"Claude Code, Codex, Cursor, and any agent that speaks ACP, added as a command or from the ACP registry."
				),
			},
			{
				title: t("Restart-proof"),
				body: t(
					"Quit, update or restart MaxHQ while agents work, and they keep going. Reboot, and each machine brings its agents back and tells you once if it cut any off."
				),
			},
			{
				title: t("Back after a reboot"),
				body: t(
					"Agents resume from their saved sessions. A busy one hears what got cut off and is asked to check it before it goes on. You can turn this off for a project."
				),
			},
			{
				title: t("Start one anywhere"),
				body: t(
					"Start an agent in a project or any folder, on any device. If you don't pick one, MaxHQ takes the device with the most free CPU and memory."
				),
			},
			{
				title: t("Modes and effort"),
				body: t(
					"Set what each agent may do without asking, from Ask first to Full access, and how hard Claude Code and Codex think."
				),
			},
			{
				title: t("Compact at"),
				body: t(
					"Pick the context size at which each agent compacts, or leave it to the model."
				),
			},
			{
				title: t("Move an agent"),
				body: t(
					"Move an agent to another device, another account, or a local or cloud model."
				),
			},
			{
				title: t("Memory and CPU"),
				body: t(
					"Each agent shows what it uses. A process that runs away gets a card with Stop and Let it run, and idle CLIs are released when memory runs low."
				),
			},
			{
				title: t("Panes and splits"),
				body: t("Put agents, notes, files and visuals side by side, as tabs in panes."),
				tags: ["desktop"],
			},
			{
				title: t("Open in your editor"),
				body: t(
					"Open an agent's folder in Cursor or VS Code. A folder in a container opens over Remote-SSH."
				),
				tags: ["desktop"],
			},
		],
	},
	{
		id: "conversations",
		title: t("Conversations"),
		lede: t("Talk to an agent, point it at what matters, and keep what it says."),
		guide: "agents-composer",
		items: [
			{
				title: t("Slash commands"),
				body: t(
					"Type / for the commands the agent's CLI offers. /model, /effort and /permissions open MaxHQ's own pickers."
				),
			},
			{
				title: t("Queue and steer"),
				body: t(
					"Queue a message while an agent works, or send it now to steer the agent with it."
				),
			},
			{
				title: t("Context pills"),
				body: t(
					"Type @ for files, folders, agents and notes, # for pull and merge requests, and $ for skills."
				),
			},
			{
				title: t("Control pills"),
				body: t(
					"Hand an agent another agent to read or to control. Control asks you first, and says how long it lasts."
				),
			},
			{
				title: t("Pictures"),
				body: t(
					"Attach or paste pictures. Each device shrinks them to fit each vendor's limits."
				),
			},
			{
				title: t("Photos from your iPhone"),
				body: t("Photos copied on an iPhone paste on the Mac, several at once."),
				tags: ["macos"],
			},
			{
				title: t("Find, copy and export"),
				body: t(
					"Search a conversation, copy a reply as Markdown, or export the whole conversation."
				),
			},
			{
				title: t("Files from remote agents"),
				body: t(
					"Download a file from an agent's device to this computer, with progress and Cancel."
				),
				tags: ["desktop"],
			},
			{
				title: t("Raw text clipboard"),
				body: t(
					"Control+Shift+C, X and V copy, cut and paste plain text with nothing changed on the way."
				),
				tags: ["desktop"],
			},
		],
	},
	{
		id: "needs-you",
		title: t("What needs you"),
		lede: t("Prompts, questions and requests come to you, wherever you are."),
		guide: "notifications",
		items: [
			{
				title: t("Prompts come to you"),
				body: t(
					"Permission requests wait at the top. Allow once, allow a command for good, or deny."
				),
			},
			{
				title: t("Questions"),
				body: t("An agent's questions come as cards. Click an answer or press its number."),
			},
			{
				title: t("Things to do"),
				body: t(
					"An agent can ask you to do something outside the chat, such as plug in a phone or sign in somewhere. MaxHQ reminds you and wakes the agent once you're done."
				),
			},
			{
				title: t("Needs you"),
				body: t(
					"One list of everything that waits on you, where you settle, snooze and pin agents."
				),
			},
			{
				title: t("Alerts and pushes"),
				body: t(
					"Pick the alerts you get: input needed, errors, finished turns, updates, limits and runs to review. A restart sends one alert, not one per agent."
				),
			},
			{
				title: t("Bell and badge"),
				body: t(
					"The bell lists what needs you now, with a count on it and on the app's icon."
				),
				tags: ["desktop"],
			},
		],
	},
	{
		id: "devices",
		title: t("Devices"),
		lede: t(
			"Your computer, your Linux servers, Windows PCs and WSL, each running its own maxd."
		),
		guide: "devices",
		items: [
			{
				title: t("Add a device over SSH"),
				body: t(
					"Pick a host from your SSH config. MaxHQ checks its host key with you, copies maxd there and adds a key that can only run maxd proxy."
				),
				tags: ["desktop"],
			},
			{
				title: t("WSL distributions"),
				body: t(
					"Each WSL 2 distribution on a Windows PC is a device of its own, reached through wsl.exe."
				),
				tags: ["windows"],
			},
			{
				title: t("Device pages"),
				body: t(
					"See each device's routes, load and installs. Restart maxd, wind it down before a planned restart, or remove the device."
				),
			},
			{
				title: t("Where a connection stops"),
				body: t(
					"When a device won't connect, its page shows the step that failed and what to check."
				),
			},
			{
				title: t("Agent CLIs on every device"),
				body: t(
					"Install and update Claude Code, Codex, Cursor and ACP agents from a device's page."
				),
			},
			{
				title: t("Device links"),
				body: t(
					"Devices link to each other, so agents reach agents elsewhere and notes sync, even with the app closed."
				),
			},
			{
				title: t("Keep awake"),
				body: t("Keep a computer awake on the charger, always, or while agents work."),
			},
			{
				title: t("Host check"),
				body: t(
					"maxd host check and maxd host apply compare a Linux host with one spec file and fix what they can. The NixOS module reads the same file."
				),
			},
			{
				title: t("Tailscale is optional"),
				body: t(
					"Everything works over plain SSH. With Tailscale, adding a device lists your tailnet's machines."
				),
			},
		],
	},
	{
		id: "projects",
		title: t("Projects and containers"),
		lede: t(
			"Projects come from your agents' folders, and Incus containers give each piece of work a place of its own."
		),
		guide: "projects",
		items: [
			{
				title: t("Projects"),
				body: t(
					"Projects show up from the folders agents work in. Each device keeps its own settings for them."
				),
			},
			{
				title: t("Containers on tap"),
				body: t(
					"Make an Incus container on a Linux host with a clone of the project. Start, stop, snapshot and roll back."
				),
			},
			{
				title: t("Asks before it reaches out"),
				body: t(
					"An agent in a container asks before it reaches outside it, and the card says what could go wrong."
				),
			},
			{
				title: t("Copy a project"),
				body: t(
					"Clone a project onto another device, into a container or a folder, with the ignored files you pick, such as env files."
				),
			},
			{
				title: t("Workflows"),
				body: t(
					"Follow runs that use the maxhq.workflow spec on a canvas. MaxHQ reads their files and never runs their scripts."
				),
			},
		],
	},
	{
		id: "pulls",
		title: t("Pull and merge requests"),
		lede: t("Reviews on GitHub and GitLab, next to the agents that wrote the code."),
		guide: "projects",
		items: [
			{
				title: t("GitHub pull requests"),
				body: t(
					"Read files, checks and comments, link a pull request to an agent, and approve or merge it."
				),
			},
			{
				title: t("GitLab merge requests"),
				body: t(
					"The same for gitlab.com and your own GitLab. Each device signs in on its own, and a sign-in can be read-only."
				),
			},
			{
				title: t("Runs that wait for your review"),
				body: t(
					"A device watches GitHub for workflow runs held for your review, and tells you. You approve on GitHub."
				),
			},
		],
	},
	{
		id: "tasks",
		title: t("Scheduled tasks"),
		lede: t("Prompts that start agents by themselves."),
		guide: "scheduled-tasks",
		items: [
			{
				title: t("On a timer"),
				body: t("Run a prompt every few minutes or at set times."),
			},
			{
				title: t("From a webhook or GitHub"),
				body: t("Start a task from a webhook, with filters, or on GitHub events."),
			},
			{
				title: t("Fresh or continued"),
				body: t(
					"Start a fresh session each run, or keep one going. Tasks an agent made wait for your approval."
				),
			},
		],
	},
	{
		id: "notes",
		title: t("Notes, files and visuals"),
		lede: t("What you and your agents write down, and what they show you."),
		guide: "notes",
		items: [
			{
				title: t("Notes"),
				body: t(
					"Markdown notes for each project, synced across your devices, with earlier versions to restore. Agents read and write them once you allow it."
				),
			},
			{
				title: t("File viewer"),
				body: t("Open code, Markdown, pictures and PDFs from any device, read-only."),
			},
			{
				title: t("Visuals"),
				body: t(
					"Agents show charts, diagrams and mockups as pages in the chat and in notes. The pages stay off the network unless you let a host through."
				),
			},
			{
				title: t("Diagrams and math"),
				body: t("Replies and notes render Mermaid diagrams and math."),
			},
		],
	},
	{
		id: "terminals",
		title: t("Terminals and ports"),
		lede: t("A shell beside each agent, and the ports its programs open."),
		guide: "terminals",
		items: [
			{
				title: t("Terminal panel"),
				body: t("Open terminals beside an agent, with tabs and splits."),
				tags: ["desktop"],
			},
			{
				title: t("! commands"),
				body: t(
					"Start a message with ! to run it in the agent's shell, or !! to keep the output from the agent."
				),
				tags: ["desktop"],
			},
			{
				title: t("Ports and forwards"),
				body: t(
					"MaxHQ finds the ports an agent's programs listen on and offers to forward them to your computer."
				),
			},
			{
				title: t("Uploads and downloads"),
				body: t("Move files and folders between this computer and your devices."),
				tags: ["desktop"],
			},
		],
	},
	{
		id: "skills",
		title: t("Skills"),
		lede: t("One library of agent skills, copied where they're needed."),
		guide: "skills",
		items: [
			{
				title: t("Skill library"),
				body: t("One device keeps a library of skills from the sources you add."),
			},
			{
				title: t("Global and project skills"),
				body: t(
					"Pick the skills every agent gets, and each project's own. Agents propose changes, and you decide."
				),
			},
		],
	},
	{
		id: "usage",
		title: t("Usage and limits"),
		lede: t("How much of your plans you've used, and what happens at a limit."),
		guide: "getting-started",
		items: [
			{
				title: t("Limits at a glance"),
				body: t(
					"Claude's weekly limit and Codex's 5-hour and weekly limits. Cursor's meter sits behind a switch that's off by default."
				),
			},
			{
				title: t("Activity"),
				body: t(
					"A square for each day of the past year, darker the more turns your agents started."
				),
			},
			{
				title: t("Banked Codex resets"),
				body: t(
					"See your banked resets and when each expires, and spend one from the desktop app."
				),
			},
			{
				title: t("Continue after the limit"),
				body: t(
					"A Claude Code or Codex agent that hit its limit picks up again once the limit resets."
				),
			},
		],
	},
	{
		id: "models",
		title: t("Local and cloud models"),
		lede: t("Agents on models you run yourself, or pay for as you go."),
		guide: "local-models",
		items: [
			{
				title: t("Models on your Mac"),
				body: t(
					"Download and run llama.cpp models on an Apple silicon Mac. Your other devices can use them too."
				),
				tags: ["macos"],
			},
			{
				title: t("Your own model server"),
				body: t(
					"Use any server that speaks the Anthropic Messages API, such as Ollama, LM Studio, vLLM or llama.cpp."
				),
			},
			{
				title: t("OpenRouter"),
				body: t("Sign in with OpenRouter and pay as you go, with your credits in view."),
			},
		],
	},
	{
		id: "permissions",
		title: t("Permissions"),
		lede: t("What agents may do on their own, and what they ask you first."),
		guide: "permissions",
		items: [
			{
				title: t("Always allow"),
				body: t(
					"Allow a command for good in one project. The project's settings list each rule, and Remove takes it back."
				),
			},
			{
				title: t("Files that run later"),
				body: t(
					"Cursor and ACP agents ask before they change Git hooks, CI workflows or editor tasks, which run later with your keys."
				),
			},
			{
				title: t("Grants between agents"),
				body: t(
					"Choose which agents an agent may reach or control, how deep and how many, and see who can reach each one."
				),
			},
			{
				title: t("Access keys"),
				body: t("Let an outside tool run agents through maxd mcp, within limits you set."),
				tags: ["desktop"],
			},
		],
	},
	{
		id: "dispatcher",
		title: t("Dispatcher"),
		lede: t(
			"An agent on your computer that runs MaxHQ for you, and agents that run other agents."
		),
		guide: "dispatcher",
		items: [
			{
				title: t("Ask in plain words"),
				body: t(
					"Safe changes happen at once with Undo, and risky ones wait in a plan you confirm."
				),
			},
			{
				title: t("How-to answers"),
				body: t(
					"Ask how to do something. It answers from the guide and links to the view you need."
				),
			},
			{
				title: t("Agents that run agents"),
				body: t(
					"Agents you allow can start, message, wait on and stop other agents, on any device."
				),
			},
			{
				title: t("Chats by topic"),
				body: t("Keep a chat for each topic, and find, rename or archive them."),
			},
		],
	},
	{
		id: "phone",
		title: t("Phone app"),
		lede: t("The same agents on your iPhone or Android phone, for when you're away."),
		guide: "phones",
		items: [
			{
				title: t("QR pairing"),
				body: t(
					"Pair with a one-time code from Settings on your computer. One phone can pair with several computers."
				),
			},
			{
				title: t("Answer anywhere"),
				body: t(
					"Read conversations, answer prompts and questions, and send messages with the same pills and / commands."
				),
				tags: ["phone"],
			},
			{
				title: t("Pushes with your own keys"),
				body: t(
					"Pushes use your own APNs key or Firebase project. Deny a permission request right from the notification, or open it to allow."
				),
				tags: ["phone"],
			},
			{
				title: t("Direct or over SSH"),
				body: t(
					"The phone reaches a device over SSH, or directly over TLS pinned at pairing once you turn on its network access."
				),
				tags: ["phone"],
			},
			{
				title: t("Limited until you allow more"),
				body: t(
					"Starting agents, changing settings and forwarding ports need Let this phone do everything, which is off by default."
				),
			},
		],
	},
	{
		id: "updates",
		title: t("Updates and settings"),
		lede: t("Updates for every part, and the app in your language."),
		guide: "updates",
		items: [
			{
				title: t("Signed updates"),
				body: t("The app checks for updates and installs them itself. Each one is signed."),
				tags: ["desktop"],
			},
			{
				title: t("Update everything"),
				body: t("Update maxd and the agent CLIs on every device with one click."),
				tags: ["desktop"],
			},
			{
				title: t("Five languages"),
				body: t(
					"English, Nederlands, Deutsch, Français and Español, or your system's language."
				),
			},
			{
				title: t("Keyboard shortcuts"),
				body: t(
					"Keys for agents, panes, the sidebar and the composer, all listed on one page."
				),
				tags: ["desktop"],
			},
		],
	},
];
