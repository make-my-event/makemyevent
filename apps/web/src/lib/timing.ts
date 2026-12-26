import "server-only";
import { headers } from "next/headers";
import { cache } from "react";

/**
 * Where a page's time goes, one log line per step: the sign-in check, each
 * database transaction (split into opening it, the work, and committing),
 * and so on. Lines from one request share its id, so the steps read as a
 * waterfall; Vercel's own record of the request gives the total, and what
 * the steps do not cover is rendering.
 *
 * `cpu` is the process's CPU time over the step. A process may serve a few
 * requests at once, so read it as a rough figure.
 */

type Clock = { start: number; seq: number; id: string | null };

/** Per request: cache() gives each request its own. */
const clock = cache(async (): Promise<Clock> => {
	let id: string | null = null;
	try {
		id = (await headers()).get("x-vercel-id");
	} catch {
		// Outside a request (a script, a test): no id, still timed.
	}
	return { start: performance.now(), seq: 0, id };
});

async function currentClock(): Promise<Clock | null> {
	try {
		return await clock();
	} catch {
		return null;
	}
}

const round = (ms: number) => Math.round(ms * 10) / 10;

export async function logStep(
	step: string,
	startedAt: number,
	parts: Record<string, number> = {},
	cpuFrom?: NodeJS.CpuUsage,
): Promise<void> {
	const c = await currentClock();
	const now = performance.now();
	const cpu = cpuFrom ? process.cpuUsage(cpuFrom) : null;
	const line: Record<string, unknown> = {
		event: "timing",
		step,
		ms: round(now - startedAt),
		...Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, round(v)])),
	};
	if (cpu) line.cpu = round((cpu.user + cpu.system) / 1000);
	if (c) {
		line.request = c.id;
		line.seq = ++c.seq;
		line.at = round(startedAt - c.start);
	}
	console.info(JSON.stringify(line));
}

/** Runs `work` and logs how long it took under `step`. */
export async function timed<T>(
	step: string,
	work: () => Promise<T>,
): Promise<T> {
	await currentClock();
	const startedAt = performance.now();
	const cpu = process.cpuUsage();
	try {
		return await work();
	} finally {
		void logStep(step, startedAt, {}, cpu);
	}
}
