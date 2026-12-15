// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReactNode } from "react";

/** The app icon, drawn small, as the header's mark. */
export const Logo = ({ size = 30 }: { size?: number }) => (
	<svg width={size} height={size} viewBox="100 100 824 824" aria-hidden="true">
		<rect x="100" y="100" width="824" height="824" rx="185" fill="#14181F" />
		<rect x="212" y="232" width="150" height="560" rx="36" fill="#262C36" />
		<rect x="402" y="232" width="410" height="270" rx="36" fill="#2C333E" />
		<rect x="402" y="542" width="190" height="250" rx="36" fill="#2C333E" />
		<rect x="622" y="542" width="190" height="250" rx="36" fill="#2C333E" />
		<circle cx="287" cy="312" r="34" fill="#3FB37F" />
		<circle cx="287" cy="412" r="34" fill="#E8C547" />
		<circle cx="287" cy="512" r="34" fill="#5B6472" />
	</svg>
);

export const DownloadIcon = () => (
	<svg
		width="18"
		height="18"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="2.2"
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
	>
		<path d="M12 4v12M6 10l6 6 6-6M5 20h14" />
	</svg>
);

export const GitHubIcon = () => (
	<svg
		width="18"
		height="18"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="2"
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
	>
		<path d="M9 19c-4 1.5-4-2-6-2.5M15 21v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.3 4.3 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12 12 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.3 4.3 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />
	</svg>
);

/** Three bars, which turn into a cross while the menu is open. */
export const MenuIcon = () => (
	<svg
		width="22"
		height="22"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="2"
		strokeLinecap="round"
		aria-hidden="true"
	>
		<path className="menu-bars" d="M4 7h16M4 12h16M4 17h16" />
		<path className="menu-cross" d="M6 6l12 12M18 6L6 18" />
	</svg>
);

export const ArrowIcon = () => (
	<svg
		width="16"
		height="16"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="2.2"
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
	>
		<path d="M5 12h14M13 6l6 6-6 6" />
	</svg>
);

export const GlobeIcon = () => (
	<svg
		width="18"
		height="18"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.8"
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
	>
		<circle cx="12" cy="12" r="9" />
		<path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" />
	</svg>
);

/** A line icon at `size`, drawn like the ones above, for section heads and lists. */
const Line = ({ size = 20, children }: { size?: number; children: ReactNode }) => (
	<svg
		width={size}
		height={size}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.8"
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
	>
		{children}
	</svg>
);

type Sized = { size?: number };

/** Two ends joined by one line: a connection with nothing in between. */
export const DirectIcon = ({ size }: Sized) => (
	<Line size={size}>
		<circle cx="5" cy="12" r="2.5" />
		<circle cx="19" cy="12" r="2.5" />
		<path d="M7.5 12h9" />
	</Line>
);

export const KeyIcon = ({ size }: Sized) => (
	<Line size={size}>
		<circle cx="8" cy="15" r="4" />
		<path d="M10.9 12.1 20 3M16 7l3 3M18.5 4.5l2 2" />
	</Line>
);

/** A plug, for the local socket. */
export const PlugIcon = ({ size }: Sized) => (
	<Line size={size}>
		<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0V8zM12 17v4" />
	</Line>
);

export const PhoneIcon = ({ size }: Sized) => (
	<Line size={size}>
		<rect x="7" y="2.5" width="10" height="19" rx="2.5" />
		<path d="M11 18h2" />
	</Line>
);

/** A terminal prompt, for agents. */
export const PromptIcon = ({ size }: Sized) => (
	<Line size={size}>
		<rect x="3" y="4" width="18" height="16" rx="2.5" />
		<path d="m7 9 3 3-3 3M12.5 15H17" />
	</Line>
);

export const LockIcon = ({ size }: Sized) => (
	<Line size={size}>
		<rect x="5" y="11" width="14" height="10" rx="2" />
		<path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
	</Line>
);

/** A shield with a check, for what's signed and checked. */
export const SignedIcon = ({ size }: Sized) => (
	<Line size={size}>
		<path d="M12 3 19 6v5.5c0 4.4-2.9 7.9-7 9.5-4.1-1.6-7-5.1-7-9.5V6l7-3z" />
		<path d="m8.8 12 2.2 2.2 4.2-4.4" />
	</Line>
);

export const CodeIcon = ({ size }: Sized) => (
	<Line size={size}>
		<path d="m8 7-5 5 5 5M16 7l5 5-5 5" />
	</Line>
);

export const WarnIcon = ({ size }: Sized) => (
	<Line size={size}>
		<path d="M12 3.5 21.5 20h-19L12 3.5z" />
		<path d="M12 10v4.5M12 17.5h.01" />
	</Line>
);

/** A shield, for reporting a security problem. */
export const ShieldIcon = ({ size }: Sized) => (
	<Line size={size}>
		<path d="M12 3 19 6v5.5c0 4.4-2.9 7.9-7 9.5-4.1-1.6-7-5.1-7-9.5V6l7-3z" />
	</Line>
);

export const CheckIcon = ({ size = 16 }: Sized) => (
	<Line size={size}>
		<path d="m5 12.5 4.5 4.5L19 7.5" />
	</Line>
);
