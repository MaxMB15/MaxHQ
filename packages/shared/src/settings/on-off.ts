// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A setting an app keeps for itself that's on until you turn it off.

/** Reads the kept setting: on unless it was turned off. */
export const readOnOff = (raw: string | null): boolean => raw !== "off";

/** The setting as kept. */
export const writeOnOff = (on: boolean): string => (on ? "on" : "off");
