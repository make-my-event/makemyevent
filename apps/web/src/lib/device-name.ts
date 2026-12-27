/**
 * How a signed-in device is named on the Security page, from what its
 * browser said about itself (the user agent Supabase recorded). Pure, so it
 * can be tested. A guess: a browser can say anything, so the page never
 * relies on it for anything but a label.
 */

const BROWSERS: [RegExp, string][] = [
	[/\bEdg(e|A|iOS)?\//, "Edge"],
	[/\bOPR\/|\bOpera\b/, "Opera"],
	[/\bSamsungBrowser\//, "Samsung Internet"],
	[/\bFirefox\/|\bFxiOS\//, "Firefox"],
	[/\bCriOS\/|\bChrome\//, "Chrome"],
	[/\bSafari\//, "Safari"],
];

const SYSTEMS: [RegExp, string][] = [
	[/\biPhone\b/, "iPhone"],
	[/\biPad\b/, "iPad"],
	[/\bAndroid\b/, "Android"],
	[/\bCrOS\b/, "ChromeOS"],
	[/\bWindows\b/, "Windows"],
	[/\bMac OS X\b|\bMacintosh\b/, "Mac"],
	[/\bLinux\b/, "Linux"],
];

/** "Chrome on Android", "Safari on iPhone"; "Unknown device" when unclear. */
export function deviceName(userAgent: string | null | undefined): string {
	const agent = userAgent ?? "";
	const browser = BROWSERS.find(([pattern]) => pattern.test(agent))?.[1];
	const system = SYSTEMS.find(([pattern]) => pattern.test(agent))?.[1];
	if (browser && system) return `${browser} on ${system}`;
	return browser ?? system ?? "Unknown device";
}

/**
 * Part of an address, enough to tell two places apart and not enough to
 * pinpoint one: the first two parts of an IPv4 address, the first two
 * groups of an IPv6 one. Null when there is none.
 */
export function maskedAddress(ip: string | null | undefined): string | null {
	if (!ip) return null;
	const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip);
	if (v4) return `${v4[1]}.${v4[2]}.x.x`;
	if (ip.includes(":")) {
		const groups = ip.split(":").filter(Boolean).slice(0, 2);
		return groups.length === 2 ? `${groups.join(":")}:…` : null;
	}
	return null;
}

/** "just now", "5 minutes ago", "yesterday", "3 days ago". */
export function timeAgo(at: Date, now: Date): string {
	const seconds = Math.round((at.getTime() - now.getTime()) / 1000);
	if (seconds > -60) return "just now";
	const words = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
	const steps: [Intl.RelativeTimeFormatUnit, number][] = [
		["minute", 60],
		["hour", 60 * 60],
		["day", 24 * 60 * 60],
		["month", 30 * 24 * 60 * 60],
		["year", 365 * 24 * 60 * 60],
	];
	let unit: Intl.RelativeTimeFormatUnit = "minute";
	let size = 60;
	for (const [name, length] of steps)
		if (-seconds >= length) [unit, size] = [name, length];
	return words.format(Math.round(seconds / size), unit);
}
