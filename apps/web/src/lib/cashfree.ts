import "server-only";
import { createHash } from "node:crypto";
import { type PaymentMethod, paymentMethodOf } from "@makemyevent/core";
import { decimalToMinor, minorToDecimal } from "@makemyevent/core/fees";
import { z } from "zod";
import {
	type CashfreeRefund,
	readRefund,
	refundIdempotencyKey,
} from "./cashfree-refund.ts";
import {
	type CashfreeSettlement,
	readSettlement,
} from "./cashfree-settlement.ts";

/**
 * Cashfree Payment Gateway, from this server only.
 *
 * Configured by, in the app's environment (never NEXT_PUBLIC_):
 *   CASHFREE_ENV         sandbox or production
 *   CASHFREE_APP_ID      the client id; sandbox ids start "TEST"
 *   CASHFREE_SECRET_KEY  the client secret; also verifies webhooks
 *   CASHFREE_NOTIFY_URL  optional: where Cashfree sends this order's
 *                        webhooks, for a dev server behind a tunnel
 *
 * The keys must match the environment: sandbox keys with production, or the
 * other way round, are refused, so test money can't be mistaken for real
 * money. The host is fixed per environment, never built from input.
 *
 * Logs carry order ids and Cashfree's error codes only: never a key, an
 * email or a phone number.
 */

/**
 * 2026-01-01: the first version that keeps order_meta.upi_app_priority
 * (2025-01-01 accepts it and drops it; both checked in sandbox on
 * 2026-12-01, with Get Order and Get Payments unchanged for what we read).
 */
const API_VERSION = "2026-01-01";

/**
 * The UPI apps shown as buttons on a phone, in this order. Cashfree's
 * mobile-web checkout always shows the top three of this list, installed or
 * not, so a guest can tap Google Pay rather than scan a QR on the phone
 * they're paying with (Cashfree docs: UPI app reordering).
 */
const UPI_APP_PRIORITY = ["gpay", "phonepe", "paytm"] as const;
const TIMEOUT_MS = 10_000;

const HOSTS = {
	sandbox: "https://sandbox.cashfree.com",
	production: "https://api.cashfree.com",
} as const;

export type CashfreeMode = keyof typeof HOSTS;

type Config = {
	mode: CashfreeMode;
	appId: string;
	secret: string;
	notifyUrl: string | null;
};

/** Null when payments aren't set up here; throws when set up wrongly. */
export function cashfreeConfig(): Config | null {
	const mode = process.env.CASHFREE_ENV;
	const appId = process.env.CASHFREE_APP_ID;
	const secret = process.env.CASHFREE_SECRET_KEY;
	if (!mode && !appId && !secret) return null;
	if (mode !== "sandbox" && mode !== "production")
		throw new Error("CASHFREE_ENV must be sandbox or production");
	if (!appId || !secret)
		throw new Error("CASHFREE_APP_ID and CASHFREE_SECRET_KEY are both needed");
	const testKeys = appId.startsWith("TEST") || secret.includes("_test_");
	if (testKeys !== (mode === "sandbox"))
		throw new Error(
			`Cashfree keys don’t match CASHFREE_ENV=${mode}: sandbox keys go with sandbox only`,
		);
	const notify = process.env.CASHFREE_NOTIFY_URL || null;
	if (notify !== null) {
		const url = new URL(notify);
		if (url.protocol !== "https:" || notify.length > 250)
			throw new Error(
				"CASHFREE_NOTIFY_URL must be an https URL of 250 characters at most",
			);
	}
	return { mode, appId, secret, notifyUrl: notify };
}

/** The mode the browser's checkout opens in. */
export function cashfreeMode(): CashfreeMode | null {
	return cashfreeConfig()?.mode ?? null;
}

export class CashfreeError extends Error {
	constructor(
		message: string,
		/** Cashfree's own code, when it sent one; safe to log. */
		readonly code: string | null,
		readonly status: number | null,
	) {
		super(message);
		this.name = "CashfreeError";
	}
}

async function call(
	config: Config,
	method: "GET" | "POST",
	path: string,
	body?: unknown,
	idempotencyKey?: string,
): Promise<unknown> {
	const headers: Record<string, string> = {
		accept: "application/json",
		"x-api-version": API_VERSION,
		"x-client-id": config.appId,
		"x-client-secret": config.secret,
	};
	if (body !== undefined) headers["content-type"] = "application/json";
	if (idempotencyKey) headers["x-idempotency-key"] = idempotencyKey;
	let response: Response;
	try {
		response = await fetch(`${HOSTS[config.mode]}/pg${path}`, {
			method,
			headers,
			body: body === undefined ? null : JSON.stringify(body),
			signal: AbortSignal.timeout(TIMEOUT_MS),
			cache: "no-store",
			redirect: "error",
		});
	} catch (error) {
		throw new CashfreeError(
			error instanceof Error && error.name === "TimeoutError"
				? "Cashfree took too long to answer"
				: "Cashfree couldn’t be reached",
			null,
			null,
		);
	}
	const text = await response.text();
	let json: unknown = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {
		json = null;
	}
	if (!response.ok) {
		const code =
			typeof json === "object" && json !== null && "code" in json
				? String((json as { code: unknown }).code).slice(0, 80)
				: null;
		throw new CashfreeError(
			`Cashfree answered ${response.status}`,
			code,
			response.status,
		);
	}
	return json;
}

const orderEntity = z.object({
	order_id: z.string(),
	order_amount: z.union([z.number(), z.string()]),
	order_currency: z.string(),
	order_status: z.string(),
	payment_session_id: z.string().min(10).max(512).optional(),
});

/**
 * Cashfree's customer id: alphanumeric only, so a hash of the email rather
 * than the email itself.
 */
function customerId(email: string): string {
	return `g${createHash("sha256").update(email).digest("hex").slice(0, 40)}`;
}

/**
 * The phone as Cashfree takes it: an Indian number as its ten digits,
 * another with its + and country code.
 */
export function cashfreePhone(phone: string): string {
	const digits = phone.replace(/^\+/, "");
	return digits.startsWith("91") && digits.length === 12
		? digits.slice(2)
		: `+${digits}`;
}

export type NewOrder = {
	orderId: string;
	totalMinor: bigint;
	currency: string;
	name: string;
	email: string;
	phone: string;
	returnUrl: string;
	expiresAt: Date;
	note: string;
};

/**
 * Creates the order on Cashfree's side; returns its payment session, which
 * the browser's checkout opens. Our order id is both Cashfree's order id
 * and the idempotency key, so a retried call can't make a second order.
 */
export async function createOrder(order: NewOrder): Promise<string> {
	const config = cashfreeConfig();
	if (!config) throw new CashfreeError("Payments aren’t set up", null, null);
	const json = await call(
		config,
		"POST",
		"/orders",
		{
			order_id: order.orderId,
			order_amount: Number(minorToDecimal(order.totalMinor)),
			order_currency: order.currency,
			customer_details: {
				customer_id: customerId(order.email),
				customer_name: order.name.slice(0, 100),
				customer_email: order.email,
				customer_phone: cashfreePhone(order.phone),
			},
			order_meta: {
				return_url: order.returnUrl,
				...(config.notifyUrl ? { notify_url: config.notifyUrl } : {}),
				upi_app_priority: UPI_APP_PRIORITY,
			},
			order_expiry_time: order.expiresAt.toISOString(),
			order_note: order.note.slice(0, 200).padEnd(3, " "),
		},
		order.orderId,
	);
	const read = orderEntity.safeParse(json);
	if (!read.success || !read.data.payment_session_id)
		throw new CashfreeError("Cashfree’s answer wasn’t an order", null, null);
	if (read.data.order_id !== order.orderId)
		throw new CashfreeError("Cashfree answered for another order", null, null);
	return read.data.payment_session_id;
}

export type CashfreeOrder = {
	status: string;
	amountMinor: bigint;
	currency: string;
};

/**
 * Cashfree's own record of an order (Get Order): the authority on whether
 * it was paid. Read only by this server, with the secret key.
 */
export async function getOrder(orderId: string): Promise<CashfreeOrder> {
	const config = cashfreeConfig();
	if (!config) throw new CashfreeError("Payments aren’t set up", null, null);
	if (!/^[0-9a-f-]{36}$/.test(orderId))
		throw new CashfreeError("Not an order id", null, null);
	const json = await call(config, "GET", `/orders/${orderId}`);
	const read = orderEntity.safeParse(json);
	if (!read.success || read.data.order_id !== orderId)
		throw new CashfreeError("Cashfree’s answer wasn’t this order", null, null);
	const amountMinor = decimalToMinor(read.data.order_amount);
	if (amountMinor === null)
		throw new CashfreeError("Cashfree’s amount wasn’t one", null, null);
	return {
		status: read.data.order_status,
		amountMinor,
		currency: read.data.order_currency,
	};
}

const paymentEntity = z.object({
	cf_payment_id: z
		.union([z.string(), z.number().int()])
		.transform(String)
		.pipe(z.string().regex(/^[0-9A-Za-z_-]{1,64}$/)),
	payment_status: z.string().max(32),
	payment_amount: z.union([z.number(), z.string()]),
	payment_currency: z.string().regex(/^[A-Z]{3}$/),
	payment_time: z.string().nullish(),
	// "upi", "credit_card", "net_banking", ...: how the guest paid.
	payment_group: z.string().max(40).nullish(),
});

export type CashfreePayment = {
	cfPaymentId: string;
	/** SUCCESS, FAILED, USER_DROPPED, PENDING, NOT_ATTEMPTED, ... */
	status: string;
	amountMinor: bigint;
	currency: string;
	/** Milliseconds, for ordering attempts; 0 when Cashfree gave none. */
	at: number;
	/** How the guest paid, in our groups; null when Cashfree didn't say. */
	method: PaymentMethod | null;
};

/** Every payment attempt on an order (Get Payments for an Order), newest first. */
export async function getPayments(orderId: string): Promise<CashfreePayment[]> {
	const config = cashfreeConfig();
	if (!config) throw new CashfreeError("Payments aren’t set up", null, null);
	if (!/^[0-9a-f-]{36}$/.test(orderId))
		throw new CashfreeError("Not an order id", null, null);
	const json = await call(config, "GET", `/orders/${orderId}/payments`);
	const read = z.array(paymentEntity).max(100).safeParse(json);
	if (!read.success)
		throw new CashfreeError(
			"Cashfree’s answer wasn’t a payment list",
			null,
			null,
		);
	const payments: CashfreePayment[] = [];
	for (const p of read.data) {
		const amountMinor = decimalToMinor(p.payment_amount);
		if (amountMinor === null) continue;
		const at = p.payment_time ? Date.parse(p.payment_time) : 0;
		payments.push({
			cfPaymentId: p.cf_payment_id,
			status: p.payment_status,
			amountMinor,
			currency: p.payment_currency,
			at: Number.isNaN(at) ? 0 : at,
			method: paymentMethodOf(p.payment_group),
		});
	}
	return payments.sort((a, b) => b.at - a.at);
}

/**
 * Whether Cashfree has paid an order's money out to us (Get Settlements by
 * Order ID): settled only when its settlement status is SUCCESS, with a
 * settlement id and amounts. Anything else, including no settlement yet,
 * is waiting. Read only by this server, with the secret key.
 */
export async function getSettlement(
	orderId: string,
): Promise<CashfreeSettlement> {
	const config = cashfreeConfig();
	if (!config) throw new CashfreeError("Payments aren’t set up", null, null);
	if (!/^[0-9a-f-]{36}$/.test(orderId))
		throw new CashfreeError("Not an order id", null, null);
	let json: unknown;
	try {
		json = await call(config, "GET", `/orders/${orderId}/settlements`);
	} catch (error) {
		// No settlement linked yet is an answer, not a failure.
		if (error instanceof CashfreeError && error.status === 404)
			return { state: "waiting", status: null };
		throw error;
	}
	const settlement = readSettlement(json, orderId);
	if (!settlement)
		throw new CashfreeError(
			"Cashfree’s answer wasn’t this order’s settlement",
			null,
			null,
		);
	return settlement;
}

/**
 * Asks Cashfree to refund part or all of a paid order (Create Refund), as
 * one attempt with its own refund id. Standard speed: UPI takes nothing
 * else, and it is what every method supports. Asking again with the same
 * id never refunds twice: Cashfree answers 409, and the refund is read back
 * instead. Throws CashfreeError when Cashfree turned it down (its status
 * says why) or couldn't be reached (no status).
 */
export async function createRefund(input: {
	orderId: string;
	cashfreeId: string;
	amountMinor: bigint;
	note: string;
}): Promise<CashfreeRefund> {
	const config = cashfreeConfig();
	if (!config) throw new CashfreeError("Payments aren’t set up", null, null);
	if (!/^[0-9a-f-]{36}$/.test(input.orderId))
		throw new CashfreeError("Not an order id", null, null);
	let json: unknown;
	try {
		json = await call(
			config,
			"POST",
			`/orders/${input.orderId}/refunds`,
			{
				refund_amount: Number(minorToDecimal(input.amountMinor)),
				refund_id: input.cashfreeId,
				// 3 to 100 characters; in sandbox a note of SUCCESS, FAILED,
				// PENDING or ACTIVE picks the outcome, so never one of those.
				refund_note: input.note.slice(0, 100).padEnd(3, " "),
				refund_speed: "STANDARD",
			},
			refundIdempotencyKey(input.cashfreeId),
		);
	} catch (error) {
		if (error instanceof CashfreeError && error.status === 409)
			return getRefund(input.orderId, input.cashfreeId);
		throw error;
	}
	const refund = readRefund(json, input.orderId, input.cashfreeId);
	if (!refund)
		throw new CashfreeError("Cashfree’s answer wasn’t this refund", null, null);
	return refund;
}

/**
 * Cashfree's own record of one refund attempt (Get Refund): the authority
 * on how it ended. Null when Cashfree has no such refund.
 */
export async function getRefund(
	orderId: string,
	cashfreeId: string,
): Promise<CashfreeRefund>;
export async function getRefund(
	orderId: string,
	cashfreeId: string,
	missingIsNull: true,
): Promise<CashfreeRefund | null>;
export async function getRefund(
	orderId: string,
	cashfreeId: string,
	missingIsNull = false,
): Promise<CashfreeRefund | null> {
	const config = cashfreeConfig();
	if (!config) throw new CashfreeError("Payments aren’t set up", null, null);
	if (
		!/^[0-9a-f-]{36}$/.test(orderId) ||
		!/^[0-9A-Za-z]{3,40}$/.test(cashfreeId)
	)
		throw new CashfreeError("Not a refund", null, null);
	let json: unknown;
	try {
		json = await call(
			config,
			"GET",
			`/orders/${orderId}/refunds/${cashfreeId}`,
		);
	} catch (error) {
		if (missingIsNull && error instanceof CashfreeError && error.status === 404)
			return null;
		throw error;
	}
	const refund = readRefund(json, orderId, cashfreeId);
	if (!refund)
		throw new CashfreeError("Cashfree’s answer wasn’t this refund", null, null);
	return refund;
}

/** For webhooks: the key they are signed with. */
export function webhookSecret(): string | null {
	return cashfreeConfig()?.secret ?? null;
}
