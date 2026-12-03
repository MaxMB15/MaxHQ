// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { registerRootComponent } from "expo";

import { App } from "./src/App";
import { registerDenyTask } from "./src/push/deny";

registerRootComponent(App);
// Android starts this without the app's screen, for a Deny pressed on a
// notification, so it's registered beside the app rather than in it.
registerDenyTask();
