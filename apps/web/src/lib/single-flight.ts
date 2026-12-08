/**
 * One piece of work per key at a time, shared by everyone who asks while it
 * runs. For refilling a cache: when an answer expires, the requests that
 * arrive together wait for one database read instead of each starting their
 * own. Without it, a busy page fills the connection pool at every expiry
 * and requests queued behind it fail (measured: quality/k6/event-rush.js).
 *
 * Per server instance only; each instance still does the work once.
 * A failure reaches everyone who was waiting on that run, and the next
 * caller starts afresh.
 */
export function singleFlight() {
	const running = new Map<string, Promise<unknown>>();
	return function shared<T>(key: string, work: () => Promise<T>): Promise<T> {
		const already = running.get(key);
		if (already) return already as Promise<T>;
		const run = work().finally(() => {
			if (running.get(key) === run) running.delete(key);
		});
		running.set(key, run);
		return run;
	};
}
