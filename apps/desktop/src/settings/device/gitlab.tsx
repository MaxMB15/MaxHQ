// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device's two GitLab cards, each fed from the device's settings: how it
// reads its GitLabs, and the tokens the containers it makes get.

import { filledContainerTokens } from "@maxhq/shared/forge/container-tokens";
import { filledGitlabSettings, runsGitlabEvents } from "@maxhq/shared/forge/gitlab-settings";
import { savePart } from "@maxhq/shared/settings/use-device-save";

import { GitlabContainersCard } from "../gitlab-containers";
import { GitlabReadsCard } from "../gitlab-reads";
import type { DeviceCardProps } from "./card";

export const GitlabReads = ({ device, name, view, saver, why }: DeviceCardProps) => (
	<GitlabReadsCard
		name={name}
		shown={filledGitlabSettings(saver.shown.gitlab)}
		why={why.gitlab}
		events={runsGitlabEvents(view, device)}
		saver={savePart(saver, "gitlab")}
	/>
);

export const GitlabContainers = ({ device, name, saver, why }: DeviceCardProps) => (
	<GitlabContainersCard
		device={device}
		name={name}
		shown={filledContainerTokens(saver.shown.gitlab_containers)}
		why={why.containerTokens}
		saver={savePart(saver, "gitlab_containers")}
	/>
);
