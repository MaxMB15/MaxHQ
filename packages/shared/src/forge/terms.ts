// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What each forge calls a pull request, in the interface's language:
// GitHub's pull requests, "PR #12", and GitLab's merge requests, "MR !12".
// A project has one forge, so its screens say one or the other.

import type { Forge, PullKey } from "../bindings";
import { t } from "../i18n";

/** A forge's words for its pull requests. */
export type ForgeTerms = {
	/** The forge's name, which isn't translated. */
	readonly name: string;
	/** One, in a sentence: "pull request" or "merge request". */
	readonly noun: string;
	/** Short for one: "PR" or "MR". */
	readonly short: string;
	/** The list's title: "Pull requests" or "Merge requests". */
	readonly list: string;
	/** The button that opens one on the forge. */
	readonly open: string;
	/** One by its number: "PR #12" or "MR !12". */
	readonly numbered: (number: number) => string;
	/** Just the number, as the forge writes it: "#12" or "!12". */
	readonly mark: (number: number) => string;
};

const GITHUB: ForgeTerms = {
	name: "GitHub",
	get noun() {
		return t("pull request");
	},
	get short() {
		return t("PR");
	},
	get list() {
		return t("Pull requests");
	},
	get open() {
		return t("Open on GitHub");
	},
	numbered: (number) => t("PR #{{value1}}", { value1: number }),
	mark: (number) => `#${number}`,
};

const GITLAB: ForgeTerms = {
	name: "GitLab",
	get noun() {
		return t("merge request");
	},
	get short() {
		return t("MR");
	},
	get list() {
		return t("Merge requests");
	},
	get open() {
		return t("Open on GitLab");
	},
	numbered: (number) => t("MR !{{value1}}", { value1: number }),
	mark: (number) => `!${number}`,
};

/** A forge's words, GitHub's for none. */
export const forgeTerms = (forge: Forge | null | undefined): ForgeTerms =>
	forge === "gitlab" ? GITLAB : GITHUB;

/** The words for the forge a PR's key is on. */
export const termsFor = (key: Pick<PullKey, "forge">): ForgeTerms => forgeTerms(key.forge);
