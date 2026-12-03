// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The chips under an agent's header for control given with a pill, on the
// holder and on the target. A tap asks, then takes the control back; why
// it didn't go shows under the chips.

import { t, useI18n } from "@maxhq/shared/i18n";

import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { takeBack } from "@maxhq/shared/agent-access/control";
import type { AgentId } from "@maxhq/shared/bindings";

import { useServices, useView } from "../../services";
import { color, radius, size, tint } from "../../theme";
import { confirm } from "../../ui/choose";
import { controlChips, type TakeBackOf } from "./control-chips";
import { loadPermissions, permissions } from "./permissions";

/** Asks, then takes control back and reads the permissions again, holding why it didn't go. */
export const useTakeBack = () => {
	const services = useServices();
	const { source } = services;
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const ask = (of: TakeBackOf) =>
		confirm(of.question, t("Take back"), () => {
			setBusy(true);
			setError(null);
			void takeBack(source, services.view.getState().view, of.grant).then((reason) => {
				setBusy(false);
				setError(reason);
				if (reason === null) void loadPermissions(permissions, source);
			});
		});
	return { busy, error, ask };
};

export const ControlChips = ({ agent }: { agent: AgentId }) => {
	useI18n();
	const view = useView((s) => s.view);
	const chips = useMemo(() => controlChips(view, agent), [view, agent]);
	const { busy, error, ask } = useTakeBack();
	if (chips.length === 0 && error === null) return null;
	return (
		<View style={styles.bar}>
			<View style={styles.row}>
				{chips.map((chip) => (
					<Pressable
						key={chip.key}
						accessibilityRole="button"
						accessibilityLabel={chip.ends ? `${chip.label}, ${chip.ends}` : chip.label}
						accessibilityHint={t("Takes the control back")}
						accessibilityState={{ disabled: busy }}
						disabled={busy}
						onPress={() => ask(chip)}
						style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
					>
						<Text style={styles.chipText} numberOfLines={1}>
							{chip.ends ? `${chip.label} · ${chip.ends}` : chip.label}
						</Text>
						<Text style={styles.action}>{t("Take back")}</Text>
					</Pressable>
				))}
			</View>
			{error ? <Text style={styles.error}>{error}</Text> : null}
		</View>
	);
};

const styles = StyleSheet.create({
	bar: {
		paddingHorizontal: 14,
		paddingVertical: 6,
		gap: 4,
		borderBottomColor: color.border,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	row: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
	chip: {
		maxWidth: "100%",
		height: 24,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 8,
		borderRadius: radius.sm,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: tint(color.connecting, 0.45),
		backgroundColor: tint(color.connecting, 0.1),
	},
	pressed: { opacity: 0.6 },
	chipText: { flexShrink: 1, color: color.connectingText, fontSize: size.tiny },
	action: { color: color.primary, fontSize: size.tiny, fontWeight: "600" },
	error: { color: color.destructive, fontSize: size.tiny },
});
