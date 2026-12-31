<!--
SPDX-License-Identifier: MIT
Copyright (c) 2026 Max Boksem
-->

# Runs that wait for your review

How MaxHQ tells you a GitHub run or a GitLab pipeline waits for you, such as a release held at its signing step until you approve it, how you approve or reject it from MaxHQ, and how you set up the GitHub App and pick the device that watches.

## What MaxHQ watches

<!-- id: approvals/watch -->

One device watches GitHub for runs that wait on you. With no device picked, it's the one that holds your GitHub sign-in. It needs the GitHub App too, with Actions: Read.

- Every hour it reads the environments of each repository the App reaches, and keeps those with an environment that names you as a required reviewer, or a team, which may hold you.
- Every minute it asks each of those repositories for its runs that wait. A check that finds nothing new doesn't count against GitHub's rate limit.
- A run that waits is read as you, so GitHub says whether you may review it, and which of its jobs wait. A run held only by a wait timer names no one, and waits on no one.

Each environment a run waits on for you becomes a card. It goes once the run moves on, whoever reviewed it and wherever. If a later job in the same run asks again, a new card comes.

## What MaxHQ watches on GitLab

<!-- id: approvals/gitlab -->

A GitLab is watched by each device signed in to it in a way that may approve, under Settings › GitLab, unless you picked one device to watch, which then watches every GitLab it's signed in to, with a sign-in that only reads too.

- Every hour it looks at the GitLab projects MaxHQ knows on that host, from your projects' remotes, and keeps those you may run jobs in, as a Developer or more.
- Every minute it asks each of them for its manual jobs and its deployments held for approval. GitLab counts every request against its rate limit, a repeat one too, so the device paces itself by GitLab's limit and leaves some of it for you.
- A deployment to a protected environment that waits for approval becomes a card when its approval rules name you, a role you have, or a group, which may hold you. Deployment approvals need GitLab Premium or Ultimate; the card says when the project's plan lacks them, or when the project doesn't let whoever started a pipeline approve it and you did.
- A manual job becomes a card when its pipeline waits on it, which GitLab calls blocking. Settings can count every manual job, or none.
- Only the newest pipeline of each branch or tag counts, and none older than a week at first, since a GitLab pipeline can wait for weeks.

## Where a run that waits shows

<!-- id: approvals/where -->

- A card at the top of the sidebar, under any program asking to get in, one row for each run that waits, oldest first, with how long it has waited. Click a row to open its card in place, and again to close it. The cards and Needs you take half of the sidebar at most and scroll past that, and an open card keeps its buttons in sight.
- Your phones get one push for each environment a run waits on, time-sensitive, under the Approvals switch, which is on at first. There's no reminder. Tap it to open the card. Its one button is Reject, which waits for the phone to unlock; approving takes the card, since a notification shows only part of the run.
- Your computer shows a notification once for each, with the prompt sound, under the Approvals alert in Settings › Notifications. Click it to open the card in the sidebar.
- The bell lists it under Now, as "Waits for your review" with its jobs, and the badge counts it until the run moves on. Click the row to open the card. Earlier keeps it afterward, and a click there opens the newest run that still waits.
- Dismiss it, with the × on its row in the bell or the sidebar, and it counts nowhere and folds under "1 dismissed run still waits" until it moves on. See [Dismiss what you don't want to hear about](notifications.md#dismiss-what-you-dont-want-to-hear-about).

The card names the repository or its project, the workflow and run, who started it, the tag or branch, the commit, the environment, the jobs that wait and how long it has waited. Review on GitHub opens the run there. A GitLab card names the pipeline, and the job for a manual job, and Open on GitLab opens it there. Approve and Reject answer it from MaxHQ, as the next section says. A card says when GitHub doesn't let you review that run, such as when the environment stops whoever started a run from reviewing it, and when a run has waited over a week, since its builds may be gone.

## Approve or reject from MaxHQ

<!-- id: approvals/answer -->

The device that watches answers as you, with your own GitHub sign-in there. The GitHub App's bot never does: only a required reviewer's review counts. Agents can't answer a run either.

- **On your computer**: open the card and click **Approve** or **Reject**. A second step names the environment and how many jobs the answer starts or fails, says what approving risks, and takes an optional comment. **Approve and start** or **Reject the run** sends it; **Cancel** goes back. Settings can skip the step.
- **On a phone**: the card in the inbox has **Approve** and **Reject**, each opening a sheet with the same words and the comment. Any paired phone may reject. A phone may approve only on a device where your computer turned on Let this phone do everything for it, under Phones, and where Phones may approve is on. Without them, Approve stays grayed out and a line says what's missing.
- **From a push**: Reject answers at once, with no comment. Approving takes the card.

The comment is empty unless you type one, and it never names your device. On a public repository, anyone can read your review and its comment.

Once GitHub takes the answer, the card turns into the run you answered: who answered, from where and when, and the run's jobs as they move. It follows the run as often as the watch checks, and stays a while after the run ends, an hour at first. If a later job asks again, a new card comes.

When GitHub doesn't take it, the card says why:

- **The GitHub App can't review deployments yet**: the App lacks Deployments: Read and write, or the account hasn't accepted it. See below.
- **GitHub doesn't let you review this run**: the environment doesn't name you, or it prevents self-review and you started the run.
- **Someone answered this run first**, on GitHub or from another device.
- **This run is gone**, or a newer attempt took its place, so an answer meant for one attempt never reaches the next.

Approving and rejecting show only where the device that watches runs a maxd that answers, and holds your GitHub sign-in. The card says when either is missing.

On GitLab the device answers with your sign-in to that GitLab, one that may approve; a sign-in that only reads, or one through glab, shows the card with Open on GitLab alone.

- **A deployment held for approval**: Approve or Reject, with an optional comment GitLab keeps with your approval. GitLab leaves an approved deployment's job waiting for someone to run it, so once GitLab has every approval it needs, MaxHQ runs it as you, unless Settings say not to. Rejecting stops the deployment.
- **A manual job**: **Run** starts it. GitLab can't turn down a manual job, and canceling its pipeline would stop jobs that have nothing to do with it, so **Leave** keeps it waiting on GitLab, where anyone who may run it still can, and MaxHQ shows it no more. A push's Reject leaves it too.

When GitLab doesn't take an answer, the card says why: its plan has no deployment approvals, your sign-in's token lacks the api scope, its rules don't let you, someone answered first, or the pipeline is gone.

## Pick the device that watches

<!-- id: approvals/settings -->
<!-- covers: settings/approvals -->

The Approvals card in Settings › Actions and approvals covers every device. Its values are kept by the watching device's maxd, which acts on them while the app is closed.

- **Watching device**: the device that checks GitHub and pushes to your phones. **Automatic**, at first, is the device that holds your GitHub sign-in. Pick a device to watch on it and stop the watch everywhere else. Pick one that stays on and holds your GitHub sign-in. Each device says how its watch stands, such as Watching, Not watching, or what it lacks. If more than one device watches, the card says so, since each pushes the same runs.
- When the GitHub App lacks Actions: Read, the card says what to change and links to GitHub.
- **Check every**: how often the watching device asks GitHub, 1 minute at first. Pick 30 seconds up to 15 minutes, or **Custom…** for a number of seconds from 15 to 3600. A check that finds nothing new doesn't count against GitHub's rate limit.
- **Repositories**: those with an environment that names you as a reviewer, with the environments, and the GitLab projects watched, with what of each. Turn on **Mute** for one to stop its cards and pushes. Turn it off and its runs show again at the next check.
- **Confirm before answering**: whether Approve and Reject open the second step on this computer first. On at first. A phone always asks.
- **Phones may approve**: whether a phone may approve runs the watching device answers. On at first, and only for phones you let do everything there. Any paired phone may reject.
- **Keep a finished run's card**: how long a run you answered stays on its card once it ends, 1 hour at first. Pick As it ends, 15 minutes, 1 hour, 4 hours or 24 hours, or **Custom…** for a number of minutes up to a week.
- **GitLab**: each GitLab the devices are signed in to, and how each device watches it. When more than one device watches the same one, the card says so, since each pushes the same runs. These go to the devices that watch a GitLab:
    - **Hosts**: the GitLabs and their devices, with a line when a sign-in only reads, which watches only once you pick that device.
    - **Manual jobs**: Those the pipeline waits on, at first, Every manual job, or None.
    - **Leave out pipelines older than**: 7 days at first. Pick 1, 3, 7 or 30 days, Never, or **Custom…** for a number of days up to 365.
    - **Start a deployment once approved**: whether MaxHQ runs an approved deployment's job once GitLab has every approval it needs. On at first.
- **Reset to default** puts the check back to 1 minute, unmutes every repository, goes back to Automatic, asks first, lets phones approve, keeps a finished run's card an hour, counts the manual jobs a pipeline waits on, for a week, and starts an approved deployment.

## Set up the GitHub App for it

<!-- id: approvals/setup -->

The GitHub App needs Actions: Read to see runs that wait, and Deployments: Read and write to approve and reject from MaxHQ. Signing in to GitHub on the device that watches needs Enable Device Flow ticked on the App.

1. Open the App's page on GitHub and click Edit, or open Settings, Developer settings, GitHub Apps.
2. Tick Enable Device Flow under Identifying and authorizing users, and save.
3. Open Permissions & events. Under Repository permissions, set Actions to "Read-only" and Deployments to "Read and write". Save.
4. Accept the new permissions where the App is installed: Settings, Applications, Installed GitHub Apps, Configure, then accept the request.
5. In MaxHQ, sign in to GitHub on the device that should watch.

Until the App reads Actions, the Approvals settings say what's missing and how to add it. Until it may write Deployments, an answer from MaxHQ says so, and Review on GitHub still works.
