import assert from "node:assert/strict";
import { test } from "node:test";
import { deviceName, maskedAddress, timeAgo } from "./device-name.ts";

test("devices are named by browser and system", () => {
	assert.equal(
		deviceName(
			"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
		),
		"Chrome on Android",
	);
	assert.equal(
		deviceName(
			"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
		),
		"Safari on iPhone",
	);
	assert.equal(
		deviceName(
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
		),
		"Edge on Windows",
	);
	assert.equal(
		deviceName(
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:133.0) Gecko/20100101 Firefox/133.0",
		),
		"Firefox on Mac",
	);
	assert.equal(
		deviceName(
			"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1",
		),
		"Chrome on iPhone",
	);
	assert.equal(
		deviceName(
			"Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
		),
		"Samsung Internet on Android",
	);
	assert.equal(deviceName("curl/8.0"), "Unknown device");
	assert.equal(deviceName(null), "Unknown device");
});

test("addresses are shown only in part", () => {
	assert.equal(maskedAddress("49.37.10.20"), "49.37.x.x");
	assert.equal(maskedAddress("2401:4900:1c2a::1"), "2401:4900:…");
	assert.equal(maskedAddress(null), null);
	assert.equal(maskedAddress("garbage"), null);
});

test("times are said in words", () => {
	const now = new Date("2026-12-27T12:00:00Z");
	const ago = (s: number) => new Date(now.getTime() - s * 1000);
	assert.equal(timeAgo(ago(20), now), "just now");
	assert.equal(timeAgo(ago(5 * 60), now), "5 minutes ago");
	assert.equal(timeAgo(ago(3 * 3600), now), "3 hours ago");
	assert.equal(timeAgo(ago(26 * 3600), now), "yesterday");
	assert.equal(timeAgo(ago(4 * 86400), now), "4 days ago");
});
