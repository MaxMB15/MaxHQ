// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which ways the screen turns. A phone stays upright, and follows the device
// onto its side while a picture shows whole, so a wide one fills the screen.
// A tablet turns any way, as it always has.

/** Which ways the screen turns: upright only, upright or on either side, or any way. */
export type Turning = "upright" | "sideways" | "any";

/** Which ways the screen turns while a picture is `viewing` or not, on a tablet or a phone. */
export const turningOf = (viewing: boolean, tablet: boolean): Turning =>
	tablet ? "any" : viewing ? "sideways" : "upright";
