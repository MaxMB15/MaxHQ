// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device's tab in Settings: how it's reached, then a card for each part
// of its settings, which are in device/, and its test machines. Settings
// search finds the cards by their headings and labels. While the device
// doesn't answer, the top says so once, and each card shows what the device
// last had with its controls off.

import { useServices, useViewOf } from "@/app/services";
import { TestMachines } from "@/test-hosts/device-test-hosts";

import type { DeviceId } from "@maxhq/shared/bindings";
import { filledCleanUp } from "@maxhq/shared/clean-up/settings";
import { filledContainerTokens } from "@maxhq/shared/forge/container-tokens";
import { filledGitlabSettings, runsGitlabEvents } from "@maxhq/shared/forge/gitlab-settings";
import type { DeviceCardId } from "@maxhq/shared/guide/settings-link";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { connectionFacts } from "@maxhq/shared/settings/connection";
import { filledWorktreeSettings, settingsBlocks } from "@maxhq/shared/settings/device-settings";
import { filledPictures } from "@maxhq/shared/settings/pictures";
import { filledSavedFiles } from "@maxhq/shared/settings/saved-files";
import { savePart, useDeviceSave } from "@maxhq/shared/settings/use-device-save";
import { deviceLive } from "@maxhq/shared/test-hosts/place";
import type { EntityKind, ViewState } from "@maxhq/shared/view/replica";

import { CleanUpCard } from "./clean-up";
import { CardScope, Section } from "./controls";
import type { DeviceCardProps } from "./device/card";
import { deviceCards } from "./device/cards";
import { InboxCard } from "./device/inbox";
import { NetworkCard } from "./device/network";
import { NewAgentsCard } from "./device/new-agents";
import { OfflineNote } from "./device/offline";
import { ResourcesCard } from "./device/resources";
import { SetupTokensCard, TerminalsCard } from "./device/terminals";
import { LibraryCard, WorkspacesCard } from "./device/workspaces";
import { GitlabContainersCard } from "./gitlab-containers";
import { GitlabReadsCard } from "./gitlab-reads";
import { PhoneAddress } from "./phones-settings";
import { PictureRows } from "./picture-fit";
import { SavedFilesCard } from "./saved-files";
import { deviceCardId } from "./store";
import { Value } from "./value";
import { WorktreesCard } from "./worktree-settings";

/** The Connection card: what the view knows about how the device is reached, each to copy. */
const Connection = ({ device, view }: { device: DeviceId; view: ViewState }) => {
	useI18n();
	return (
		<Section title={translate("Connection")} id={deviceCardId("connection")}>
			<dl className="grid grid-cols-[150px_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 px-4 pt-2.5 pb-3.5 text-[12.5px]">
				{connectionFacts(view, device).map((fact) => (
					<div key={fact.label} className="contents">
						<dt className="text-muted-foreground">{fact.label}</dt>
						<dd className="flex min-w-0">
							<Value text={fact.value} what={fact.label} />
						</dd>
					</div>
				))}
			</dl>
			<PhoneAddress device={device} />
		</Section>
	);
};

// What the device's tab reads from the view.
const KINDS: readonly EntityKind[] = [
	"device",
	"device_settings",
	"device_tools",
	"device_link",
	"network",
	"account",
	"network_access",
	"phone_session",
	"phone",
	"phone_book",
	"skill_library",
	"test_host",
	"test_lease",
	"credential",
];

/** The cards of `device`'s tab, or of those in `only`, while a search picks some. */
export const DeviceSettings = ({
	device,
	name,
	only,
}: {
	device: DeviceId;
	/** The device's name, as the sidebar shows it. */
	name: string;
	only?: ReadonlySet<DeviceCardId> | null;
}) => {
	useI18n();
	const { source } = useServices();
	const view = useViewOf(KINDS);
	const now = useNow(5000);
	const live = deviceLive(view, device, now);
	const saver = useDeviceSave(source, view, device);
	const why = settingsBlocks(view, device, name, live);
	const os = view.tables.device.get(device)?.os;
	const listed = new Set(deviceCards(view, device).map((card) => card.id));
	const shows = (card: DeviceCardId) => listed.has(card) && (!only || only.has(card));
	const card: DeviceCardProps = { device, name, os, live, view, saver, why };
	return (
		<CardScope.Provider value={name}>
			{live ? null : <OfflineNote device={device} name={name} view={view} now={now} />}
			{shows("connection") ? <Connection device={device} view={view} /> : null}
			{shows("new-agents") ? <NewAgentsCard {...card} /> : null}
			{shows("worktrees") ? (
				<WorktreesCard
					device={device}
					name={name}
					shown={filledWorktreeSettings(saver.shown.worktrees)}
					why={why.worktrees}
					saver={savePart(saver, "worktrees")}
				/>
			) : null}
			{shows("clean-up") ? (
				<CleanUpCard
					device={device}
					name={name}
					shown={filledCleanUp(saver.shown.clean_up)}
					why={why.cleanUp}
					saver={savePart(saver, "clean_up")}
				/>
			) : null}
			{shows("saved-files") ? (
				<SavedFilesCard
					device={device}
					name={name}
					os={os}
					shown={filledSavedFiles(saver.shown.saved_files)}
					why={why.savedFiles}
					saver={savePart(saver, "saved_files")}
				/>
			) : null}
			{shows("inbox") ? <InboxCard {...card} /> : null}
			{shows("resources") ? <ResourcesCard {...card} /> : null}
			{shows("pictures") ? (
				<Section
					title={translate("Pictures")}
					id={deviceCardId("pictures")}
					label={translate("Pictures on {{name}}", { name: name })}
					hint={translate("On by default, at each vendor's limits")}
				>
					<PictureRows
						pictures={filledPictures(saver.shown.pictures)}
						why={why.pictures}
						saver={savePart(saver, "pictures")}
					/>
				</Section>
			) : null}
			{shows("terminals") ? <TerminalsCard {...card} /> : null}
			{shows("setup-tokens") ? <SetupTokensCard {...card} /> : null}
			{shows("workspaces") ? <WorkspacesCard {...card} /> : null}
			{shows("library") ? <LibraryCard {...card} /> : null}
			{shows("network") ? <NetworkCard {...card} /> : null}
			{shows("gitlab-reads") ? (
				<GitlabReadsCard
					name={name}
					shown={filledGitlabSettings(saver.shown.gitlab)}
					why={why.gitlab}
					events={runsGitlabEvents(view, device)}
					saver={savePart(saver, "gitlab")}
				/>
			) : null}
			{shows("gitlab-containers") ? (
				<GitlabContainersCard
					device={device}
					name={name}
					shown={filledContainerTokens(saver.shown.gitlab_containers)}
					why={why.containerTokens}
					saver={savePart(saver, "gitlab_containers")}
				/>
			) : null}
			{shows("test-machines") ? (
				<TestMachines device={device} name={name} live={live} view={view} />
			) : null}
		</CardScope.Provider>
	);
};
