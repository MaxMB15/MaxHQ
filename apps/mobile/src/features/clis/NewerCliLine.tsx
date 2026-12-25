// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The line under a form's model picker while a newer version of the CLI
// that lists its models is out, which may bring the model you miss, with
// Update where MaxHQ may. Nothing while it's current.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, View } from "react-native";

import type { Account, WorkspaceId } from "@maxhq/shared/bindings";
import { newerCli, type NewerCli } from "@maxhq/shared/fleet/clis";
import { useAction } from "@maxhq/shared/lib/use-action";

import { useServices, useView } from "../../services";
import { Button } from "../../ui/Button";
import { Muted, NoteLine } from "../devices/section";
import { useLetsPhone } from "../phone/everything";

export const NewerCliLine = ({
	account,
	workspace,
}: {
	account: Account;
	workspace: WorkspaceId | null;
}) => {
	const view = useView((s) => s.view);
	const newer = newerCli(view, account, workspace);
	return newer ? <Line newer={newer} /> : null;
};

const Line = ({ newer: { row, text } }: { newer: NewerCli }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const lets = useLetsPhone(row.device);
	const { busy, note, run } = useAction();
	return (
		<View style={styles.line}>
			<View style={styles.text}>
				<Muted>{row.status.tone === "busy" ? row.status.text : text}</Muted>
				<NoteLine note={note} />
			</View>
			{row.canUpdate && lets ? (
				<Button
					label={t("Update")}
					small
					disabled={busy}
					onPress={() =>
						void run(t("Sending"), () => source.updateTools(row.device, [row.target]))
					}
				/>
			) : null}
		</View>
	);
};

const styles = StyleSheet.create({
	line: { flexDirection: "row", alignItems: "center", gap: 10 },
	text: { flex: 1, gap: 2 },
});
