// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// GitLab's one-time steps on the phone: an OAuth application of your own
// on each host, which isn't confidential so it takes the device flow, and
// the scopes a sign-in asks for. Worded as the desktop's GitLab page words
// them, and shown the way the other logins' steps are: text between
// backticks shows as code, and a web address as a link.

import { t } from "@maxhq/shared/i18n";
import type { LoginSteps } from "@maxhq/shared/settings/login-steps";

/** GitLab's steps, with the line under its name in Settings. */
export const GITLAB_STEPS: LoginSteps & { readonly hint: string } = {
	get title() {
		return t("GitLab");
	},
	get hint() {
		return t("Each device's own sign-in to each GitLab host, for its merge requests");
	},
	get before() {
		return [
			t(
				"Each device that runs agents on GitLab projects signs in to each GitLab host by itself, through your own OAuth application there. MaxHQ ships none, and never uses glab's."
			),
		];
	},
	get steps() {
		return [
			t(
				"Open `https://gitlab.com/-/user_settings/applications`, signed in to your GitLab account. On a GitLab of your own, open the same page there: your avatar, Edit profile, Access, Applications. A group's Settings, Applications works too."
			),
			t("Click Add new application. Name: `MaxHQ`."),
			t(
				"Redirect URI: `http://localhost/`. The device flow doesn't use it, but the form asks for one."
			),
			t(
				"Untick Confidential. GitLab refuses the device flow for a confidential application."
			),
			t(
				"Under Scopes, tick `api` and `read_user`. For a sign-in that only reads, tick `read_api` and `read_user` instead."
			),
			t(
				"Click Save application. Copy the Application ID into MaxHQ as the client ID. MaxHQ never needs the Secret."
			),
			t(
				"In MaxHQ, type the host, tick the devices and click Sign in. Each device shows a code of its own. Enter it on the page that opens and click Authorize."
			),
		];
	},
	get after() {
		return [
			t(
				"The device flow needs GitLab 17.9 or later. On an older GitLab, paste a token instead: a personal access token with the `api` scope, or `read_api` to only read. Tokens are pasted on the Mac."
			),
			t(
				"Each device keeps its sign-ins in `secrets/gitlab.json`, 0600, refreshes them itself and never sends them back: not to the app, a phone, another device, an agent or a container. Forget deletes the sign-in on that device."
			),
			t(
				"A device where glab is signed in to a host reads that host's merge requests through glab, but doesn't merge or approve. Sign glab out with `glab auth logout --hostname <host>`."
			),
			t(
				"A GitLab whose certificate chains to a CA of your own needs that CA's certificate, which you choose on the Mac when you sign in."
			),
		];
	},
};
