// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The parts of React Native's list that native-list.ts calls as the native
// side and React would. The package ships no types for them.

declare module "@react-native/virtualized-lists/Lists/VirtualizedList" {
	import type { ReactElement } from "react";

	type Props = Record<string, unknown>;
	type State = Record<string, unknown>;

	export default class VirtualizedList {
		constructor(props: Props);
		static getDerivedStateFromProps(props: Props, state: State): State;
		props: Props;
		state: State;
		context: unknown;
		updater: {
			enqueueSetState: (
				list: unknown,
				change: State | ((state: State, props: Props) => State | null)
			) => void;
		};
		render(): ReactElement<{ children: unknown }>;
		componentDidUpdate(before: Props): void;
		_captureScrollRef(scroller: unknown): void;
		_onCellLayout(event: unknown, key: string, index: number): void;
		_onCellUnmount(key: string): void;
		_onContentSizeChange(width: number, height: number): void;
		_onLayout(event: unknown): void;
		_onScroll(event: unknown): void;
	}
}
