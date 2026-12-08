/**
 * A launch rush on one event: people opening its page, and people
 * registering through the real form action, each from their own network.
 * A third scenario sends one network past its allowance, to show what a
 * crowd behind one address (a campus, a mobile carrier's shared address)
 * meets.
 *
 * Against `next start` with a test database only: it writes real
 * registrations. Seed a published event with a free ticket first. The action
 * id changes with every build; read it from the form's request once.
 *
 *   k6 run -e BASE=http://localhost:3210 -e SLUG=... -e EVENT=... -e TICKET=... \
 *     -e NAME_FIELD=... -e EMAIL_FIELD=... -e CHOICE_FIELD=... -e CHOICE=... \
 *     -e ACTION=... -e VIEWS=100 -e REGS=5 -e SECONDS=30 quality/k6/event-rush.js
 *
 * Locally, X-Forwarded-For stands in for each person's network: off Vercel
 * the rate limiter counts its last entry (lib/rate-limiter.ts networkOf).
 */
import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";

const E = __ENV;
const BASE = E.BASE || "http://localhost:3210";
const SECONDS = Number(E.SECONDS || 30);
const page = `${BASE}/event/${E.SLUG}`;

const registered = new Counter("registered");
const refusedByLimit = new Counter("refused_by_limit");
const otherRefusal = new Counter("other_refusal");

export const options = {
	scenarios: {
		views: {
			executor: "constant-arrival-rate",
			rate: Number(E.VIEWS || 100),
			timeUnit: "1s",
			duration: `${SECONDS}s`,
			preAllocatedVUs: 50,
			maxVUs: 400,
			exec: "view",
		},
		registrations: {
			executor: "constant-arrival-rate",
			rate: Number(E.REGS || 5),
			timeUnit: "1s",
			duration: `${SECONDS}s`,
			preAllocatedVUs: 20,
			maxVUs: 400,
			exec: "registerFromOwnNetwork",
		},
		one_network: {
			executor: "shared-iterations",
			vus: 5,
			iterations: Number(E.SHARED || 80),
			maxDuration: `${SECONDS + 30}s`,
			exec: "registerFromSharedNetwork",
		},
	},
	summaryTrendStats: ["med", "p(90)", "p(95)", "p(99)", "max"],
	thresholds: {
		"http_req_failed{scenario:views}": ["rate<0.001"],
		"http_req_failed{scenario:registrations}": ["rate<0.001"],
	},
};

const run = Date.now().toString(36);

/** A network address per registration: 10.x.y.z, unique within a run. */
function networkFor(n) {
	return `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
}

function register(n, network) {
	const email = `k6-${run}-${n}@test.local`;
	const answers = {
		[E.NAME_FIELD]: `Rush ${n}`,
		[E.EMAIL_FIELD]: email,
	};
	if (E.CHOICE_FIELD) answers[E.CHOICE_FIELD] = E.CHOICE;
	const payload = JSON.stringify({
		ticketId: E.TICKET,
		answers,
		other: {},
		waitlist: false,
		quantity: 1,
		team: null,
	});
	// Multipart, as the browser sends a form action: k6 would send a plain
	// object URL-encoded, which the action does not read.
	const boundary = `----k6rush${n}`;
	const part = (name, value) =>
		`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
	const body =
		part("_1_payload", payload) +
		part("0", JSON.stringify([E.EVENT, { status: "idle" }, "$K1"])) +
		`--${boundary}--\r\n`;
	const response = http.post(page, body, {
		headers: {
			"content-type": `multipart/form-data; boundary=${boundary}`,
			accept: "text/x-component",
			"next-action": E.ACTION,
			origin: BASE,
			"x-forwarded-for": network,
		},
		tags: { name: "register" },
	});
	const answer = response.body || "";
	if (answer.includes('"status":"registered"')) registered.add(1);
	else if (answer.includes("Too many registrations")) refusedByLimit.add(1);
	else otherRefusal.add(1);
	check(response, { "answered 200": (r) => r.status === 200 });
	return answer;
}

export function view() {
	const response = http.get(page, { tags: { name: "event page" } });
	check(response, { "page 200": (r) => r.status === 200 });
}

export function registerFromOwnNetwork() {
	const n = Number(`${__VU}${__ITER}`) + __VU * 100000 + __ITER;
	register(n, networkFor(n));
}

export function registerFromSharedNetwork() {
	register(900000 + __VU * 1000 + __ITER, E.SHARED_IP || "100.64.0.1");
}
