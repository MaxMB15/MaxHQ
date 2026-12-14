<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Runs that wait for your review

How MaxHQ tells you a GitHub run waits for your review, such as a release held at its signing step until you approve it, and how you set up the GitHub App and pick the device that watches.

## What MaxHQ watches

<!-- id: approvals/watch -->

One device watches GitHub for runs that wait on you. With no device picked, it's the one that holds your GitHub sign-in. It needs the GitHub App too, with Actions: Read.

- Every hour it reads the environments of each repository the App reaches, and keeps those with an environment that names you as a required reviewer, or a team, which may hold you.
- Every minute it asks each of those repositories for its runs that wait. A check that finds nothing new doesn't count against GitHub's rate limit.
- A run that waits is read as you, so GitHub says whether you may review it, and which of its jobs wait. A run held only by a wait timer names no one, and waits on no one.

Each environment a run waits on for you becomes a card. It goes once the run moves on, whoever reviewed it and wherever. If a later job in the same run asks again, a new card comes.

## Where a run that waits shows

<!-- id: approvals/where -->

- A card at the top of the sidebar, under any program asking to get in, one row for each run that waits, oldest first, with how long it has waited. Click a row to open its card in place, and again to close it.
- Your phones get one push for each environment a run waits on, time-sensitive, under the Approvals switch, which is on at first. There's no reminder. Tap it to open the card.
- Your computer shows a notification once for each, with the prompt sound, under the Approvals alert in Settings › Notifications. Click it to open the card in the sidebar.
- The bell lists it under Now, as "Waits for your review" with its jobs, and the badge counts it until the run moves on. Click the row to open the card. Earlier keeps it afterward, and a click there opens the newest run that still waits.

The card names the repository or its project, the workflow and run, who started it, the tag or branch, the commit, the environment, the jobs that wait and how long it has waited. Review on GitHub opens the run, where you approve or reject it. A card says when GitHub doesn't let you review that run, such as when the environment stops whoever started a run from reviewing it, and when a run has waited over a week, since its builds may be gone.

## Pick the device that watches

<!-- id: approvals/settings -->
<!-- covers: settings/approvals -->

The Approvals card in Settings › Notifications covers every device. Its values are kept by the watching device's maxd, which acts on them while the app is closed.

- **Watching device**: the device that checks GitHub and pushes to your phones. **Automatic**, at first, is the device that holds your GitHub sign-in. Pick a device to watch on it and stop the watch everywhere else. Pick one that stays on and holds your GitHub sign-in. Each device says how its watch stands, such as Watching, Not watching, or what it lacks. If more than one device watches, the card says so, since each pushes the same runs.
- When the GitHub App lacks Actions: Read, the card says what to change and links to GitHub.
- **Check every**: how often the watching device asks GitHub, 1 minute at first. Pick 30 seconds up to 15 minutes, or **Custom…** for a number of seconds from 15 to 3600. A check that finds nothing new doesn't count against GitHub's rate limit.
- **Repositories**: those with an environment that names you as a reviewer, with the environments. Turn on **Mute** for one to stop its cards and pushes. Turn it off and its runs show again at the next check.
- **Reset to default** puts the check back to 1 minute, unmutes every repository and goes back to Automatic.

## Set up the GitHub App for it

<!-- id: approvals/setup -->

The GitHub App needs Actions: Read to see runs that wait, and Deployments: Read and write for approving from MaxHQ, which comes later. Signing in to GitHub on the device that watches needs Enable Device Flow ticked on the App.

1. Open the App's page on GitHub and click Edit, or open Settings, Developer settings, GitHub Apps.
2. Tick Enable Device Flow under Identifying and authorizing users, and save.
3. Open Permissions & events. Under Repository permissions, set Actions to "Read-only" and Deployments to "Read and write". Save.
4. Accept the new permissions where the App is installed: Settings, Applications, Installed GitHub Apps, Configure, then accept the request.
5. In MaxHQ, sign in to GitHub on the device that should watch.

Until the App reads Actions, the Approvals settings say what's missing and how to add it.
