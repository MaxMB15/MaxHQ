// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import "./i18n";

import { useI18n } from "@maxhq/shared/i18n";

import {
	DarkTheme,
	type LinkingOptions,
	NavigationContainer,
	type Theme,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import { Linking } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { createSource } from "./data";
import { AgentInfoScreen } from "./features/agent/AgentInfoScreen";
import { AgentScreen } from "./features/agent/AgentScreen";
import { MoveScreen } from "./features/agent/MoveScreen";
import { AgentAccessScreen } from "./features/agent/AgentAccessScreen";
import { AgentLimitsScreen } from "./features/agent/AgentLimitsScreen";
import { McpServersScreen } from "./features/agent/McpServersScreen";
import { RunningScreen } from "./features/agent/RunningScreen";
import { SubAgentsScreen } from "./features/agent/SubAgentsScreen";
import { Announcer } from "./features/attention/Announcer";
import { PromptAlerts } from "./features/attention/PromptAlerts";
import { ChangedFileScreen, ChangesScreen } from "./features/changes";
import { DeviceScreen } from "./features/devices/DeviceScreen";
import { DevicesScreen } from "./features/devices/DevicesScreen";
import { LicensesScreen } from "./features/devices/LicensesScreen";
import { RestartScreen } from "./features/inbox/RestartScreen";
import { DiagramRenderer } from "./features/diagrams/DiagramRenderer";
import { InboxScreen } from "./features/inbox/InboxScreen";
import { KeepComputerWording } from "./features/macs/useMacs";
import { NewAgentScreen } from "./features/new-agent/NewAgentScreen";
import { NoteScreen } from "./features/notes/NoteScreen";
import { NotesScreen } from "./features/notes/NotesScreen";
import { PhoneScreen } from "./features/phone/PhoneScreen";
import { MergeWaitScreen, PullScreen, PullsScreen } from "./features/pulls";
import { scanLinkOf } from "./features/scan/code";
import { ScanScreen } from "./features/scan/ScanScreen";
import { DeviceSettingsScreen } from "./features/settings/DeviceSettingsScreen";
import { ProjectSettingsScreen } from "./features/settings/ProjectSettingsScreen";
import { SettingsPageScreen } from "./features/settings/SettingsPageScreen";
import { SignInScreen } from "./features/settings/SignInScreen";
import { SkillLibraryScreen, SkillProposalScreen, SkillsScreen } from "./features/skills";
import { TaskActivityScreen, TaskEditorScreen, TasksScreen } from "./features/tasks";
import { LeaseScreen } from "./features/test-hosts/LeaseScreen";
import { UsageScreen } from "./features/usage/UsageScreen";
import { FileScreen } from "./features/viewer/FileScreen";
import { VisualScreen } from "./features/visuals/VisualScreen";
import { RunScreen } from "./features/workflow/RunScreen";
import { WorkflowsScreen } from "./features/workflow/WorkflowsScreen";
import { CopyProjectScreen } from "./features/workspaces/CopyProjectScreen";
import { NewWorkspaceScreen } from "./features/workspaces/NewWorkspaceScreen";
import {
	agentPageId,
	agentScreenId,
	deviceScreenId,
	fileScreenId,
	leaseScreenId,
	noteScreenId,
	pullScreenId,
	runScreenId,
	type Screens,
} from "./navigation";
import { pushNavigation, PushSetup } from "./push/PushSetup";
import { ServicesProvider } from "./services";
import { color } from "./theme";
import { ChooseSheet } from "./ui/ChooseSheet";
import { Guard } from "./ui/Guard";
import { Notices } from "./ui/Notices";
import { PictureViewer } from "./ui/Picture";

const Stack = createNativeStackNavigator<Screens>();

const theme: Theme = {
	...DarkTheme,
	colors: {
		...DarkTheme.colors,
		primary: color.primary,
		background: color.background,
		card: color.background,
		text: color.foreground,
		border: color.border,
		notification: color.ready,
	},
};

// Each screen draws its own compact header, as the desktop's panes do. The
// edge swipe still goes back.
const SCREEN = {
	headerShown: false,
	contentStyle: { backgroundColor: color.background },
} as const;

// maxhq://agent/<id> opens an agent, and ?attention=<id> scrolls to that
// prompt. maxhq://file/<agent>?path=<path>&line=<n> opens a file on the
// agent's device at a line. maxhq://changes/<agent> opens what changed in
// an agent's checkout, and maxhq://changed-file/<agent>?path=<path> one
// file's diff. maxhq://device/<link> opens a device's page.
// maxhq://pull/<device>/<n>?repo=<owner/repo> opens a PR, maxhq://task/<id>
// a task's history, and maxhq://task-editor?task=<id> its editor (no task
// makes a new one). maxhq://skills/<project> opens a project's skills,
// maxhq://skill-library the library, maxhq://skill-proposal/<id> a
// proposal, maxhq://workflows/<project> a project's runs and
// maxhq://run/<device>/<project>/<workflow>/<run> one run.
// maxhq://phone is the old name for Settings. A pairing code,
// maxhq:<code>, opens Scan with the code ready to pair.
// Whatever a link opens sits over the inbox, so Back has somewhere to go.
const linking: LinkingOptions<Screens> = {
	prefixes: ["maxhq://"],
	getInitialURL: async () => {
		const url = await Linking.getInitialURL();
		return url ? scanLinkOf(url) : url;
	},
	subscribe: (listener) => {
		const opened = Linking.addEventListener("url", ({ url }) => listener(scanLinkOf(url)));
		return () => opened.remove();
	},
	config: {
		initialRouteName: "Inbox",
		screens: {
			Inbox: "",
			Agent: "agent/:agent",
			Usage: "usage",
			Devices: "devices",
			Settings: { path: "settings", alias: ["phone"] },
			Scan: "scan",
			Notes: "notes/:project",
			Note: "note/:project/:note",
			File: { path: "file/:agent", parse: { line: Number } },
			Device: "device/:link",
			Licenses: "licenses/:device",
			Restart: "restart/:device",
			NewWorkspace: "new-workspace/:device",
			Lease: "lease/:device/:lease",
			Pulls: "pulls",
			Pull: { path: "pull/:device/:number", parse: { number: Number } },
			MergeWait: "merge-wait/:wait",
			Tasks: "tasks",
			TaskActivity: "task/:task",
			TaskEditor: "task-editor",
			SettingsPage: "settings/:page",
			SignIn: "sign-in/:login",
			DeviceSettings: "device-settings/:device",
			ProjectSettings: "project-settings/:project",
			AgentInfo: "agent-info/:agent",
			Changes: "changes/:agent",
			ChangedFile: "changed-file/:agent",
			MoveAgent: "move-agent/:agent",
			Running: "running/:agent",
			AgentLimits: "agent-limits/:agent",
			McpServers: "mcp-servers/:agent",
			SubAgents: "sub-agents/:agent",
			AgentAccess: "agent-access/:agent",
			NewAgent: "new-agent",
			Skills: "skills/:project",
			SkillLibrary: "skill-library",
			SkillProposal: "skill-proposal/:proposal",
			Workflows: "workflows/:project",
			Run: "run/:device/:project/:workflow/:run",
			CopyProject: "copy-project",
		},
	},
};

const Main = () => {
	useI18n();

	const [{ source, phone }] = useState(createSource);
	return (
		<SafeAreaProvider>
			<ServicesProvider source={source} phone={phone}>
				<PushSetup />
				<KeepComputerWording />
				<NavigationContainer ref={pushNavigation} theme={theme} linking={linking}>
					<Stack.Navigator
						screenOptions={SCREEN}
						screenLayout={({ route, navigation, children }) => (
							<Guard
								onBack={
									route.name === "Inbox" ? undefined : () => navigation.goBack()
								}
							>
								{children}
							</Guard>
						)}
					>
						<Stack.Screen name="Inbox" component={InboxScreen} />
						<Stack.Screen name="Agent" component={AgentScreen} getId={agentScreenId} />
						<Stack.Screen
							name="AgentInfo"
							component={AgentInfoScreen}
							getId={agentPageId}
						/>
						<Stack.Screen
							name="Changes"
							component={ChangesScreen}
							getId={agentPageId}
						/>
						<Stack.Screen
							name="ChangedFile"
							component={ChangedFileScreen}
							getId={agentPageId}
						/>
						<Stack.Screen
							name="Running"
							component={RunningScreen}
							getId={agentPageId}
						/>
						<Stack.Screen
							name="AgentLimits"
							component={AgentLimitsScreen}
							getId={agentPageId}
						/>
						<Stack.Screen
							name="McpServers"
							component={McpServersScreen}
							getId={agentPageId}
						/>
						<Stack.Screen
							name="SubAgents"
							component={SubAgentsScreen}
							getId={agentPageId}
						/>
						<Stack.Screen
							name="AgentAccess"
							component={AgentAccessScreen}
							getId={agentPageId}
						/>
						<Stack.Screen
							name="MoveAgent"
							component={MoveScreen}
							options={{ presentation: "modal" }}
						/>
						<Stack.Screen
							name="NewAgent"
							component={NewAgentScreen}
							options={{ presentation: "modal" }}
						/>
						<Stack.Screen name="Usage" component={UsageScreen} />
						<Stack.Screen name="Devices" component={DevicesScreen} />
						<Stack.Screen name="Settings" component={PhoneScreen} />
						<Stack.Screen name="SettingsPage" component={SettingsPageScreen} />
						<Stack.Screen name="SignIn" component={SignInScreen} />
						<Stack.Screen name="DeviceSettings" component={DeviceSettingsScreen} />
						<Stack.Screen name="ProjectSettings" component={ProjectSettingsScreen} />
						<Stack.Screen name="Skills" component={SkillsScreen} />
						<Stack.Screen name="SkillLibrary" component={SkillLibraryScreen} />
						<Stack.Screen name="SkillProposal" component={SkillProposalScreen} />
						<Stack.Screen name="Notes" component={NotesScreen} />
						<Stack.Screen name="Note" component={NoteScreen} getId={noteScreenId} />
						<Stack.Screen name="File" component={FileScreen} getId={fileScreenId} />
						<Stack.Screen name="Pulls" component={PullsScreen} />
						<Stack.Screen name="Pull" component={PullScreen} getId={pullScreenId} />
						<Stack.Screen name="MergeWait" component={MergeWaitScreen} />
						<Stack.Screen name="Tasks" component={TasksScreen} />
						<Stack.Screen name="TaskActivity" component={TaskActivityScreen} />
						<Stack.Screen
							name="TaskEditor"
							component={TaskEditorScreen}
							options={{ presentation: "modal" }}
						/>
						<Stack.Screen
							name="Device"
							component={DeviceScreen}
							getId={deviceScreenId}
						/>
						<Stack.Screen name="Lease" component={LeaseScreen} getId={leaseScreenId} />
						<Stack.Screen name="Workflows" component={WorkflowsScreen} />
						<Stack.Screen name="Run" component={RunScreen} getId={runScreenId} />
						<Stack.Screen
							name="CopyProject"
							component={CopyProjectScreen}
							options={{ presentation: "modal" }}
						/>
						<Stack.Screen
							name="Licenses"
							component={LicensesScreen}
							options={{ presentation: "modal" }}
						/>
						<Stack.Screen
							name="Restart"
							component={RestartScreen}
							options={{ presentation: "modal" }}
						/>
						<Stack.Screen
							name="NewWorkspace"
							component={NewWorkspaceScreen}
							options={{ presentation: "modal" }}
						/>
						<Stack.Screen
							name="Scan"
							component={ScanScreen}
							options={{ presentation: "modal" }}
						/>
					</Stack.Navigator>
				</NavigationContainer>
				<PromptAlerts />
				<Announcer />
				<PictureViewer />
				<ChooseSheet />
				<VisualScreen />
				<DiagramRenderer />
				<Notices />
			</ServicesProvider>
		</SafeAreaProvider>
	);
};

/**
 * The app. Each screen has a guard of its own, and this one catches what
 * goes wrong over them, such as in a sheet.
 */
export const App = () => (
	<>
		<Guard>
			<Main />
		</Guard>
		<StatusBar style="light" />
	</>
);
