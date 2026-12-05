import { formatRupees } from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/site-header";
import { cashfreeMode } from "@/lib/cashfree";
import { asVisitor } from "@/lib/db";
import { readOrder } from "@/lib/order-token";
import { masterKey, signView } from "@/lib/pass-token";
import { limited } from "@/lib/rate-limit";
import { settleOrder } from "@/lib/settle-order";
import { remembered } from "@/lib/shared-cache";
import styles from "./order.module.css";
import { PayAgain, StillChecking } from "./order-actions";

export const metadata: Metadata = {
	title: "Your order",
	robots: { index: false, follow: false },
	referrer: "no-referrer",
};

export const dynamic = "force-dynamic";

/** How often the page may ask Cashfree about one order. */
const CHECK_EVERY_MS = 3_000;

type Props = { params: Promise<{ token: string }> };

/** What app.order_summary returns (paid_checkout; quantity from group_booking). */
type Summary = {
	status: "pending" | "paid" | "expired" | "paid_no_place";
	last_attempt: "SUCCESS" | "FAILED" | "USER_DROPPED" | null;
	total_minor: bigint;
	currency: string;
	expires_at: Date;
	payment_session_id: string | null;
	registration_id: string | null;
	event_id: string;
	event_slug: string;
	event_title: string;
	ticket_name: string;
	purchaser_email: string;
	quantity: number;
};

/** "General", or "3 × General" for a group. */
const whatText = (order: Summary) =>
	order.quantity > 1
		? `${order.quantity} × ${order.ticket_name}`
		: order.ticket_name;

/** "a•••@gmail.com": enough to recognise, not to read off a shared screen. */
function masked(email: string): string {
	const [name = "", domain = ""] = email.split("@");
	return `${name.slice(0, 1)}•••@${domain}`;
}

/**
 * Where Cashfree sends a guest back after paying: /orders/<signed token>.
 *
 * It first asks Cashfree, from this server, how the order stands
 * (lib/settle-order.ts), then shows the order as the database has it.
 * Nothing in the URL or anything else the browser sends decides that.
 * While Cashfree has no outcome yet, the page says "confirming" and checks
 * again by itself (StillChecking).
 *
 *   confirming   paid on Cashfree's page, webhook not here yet
 *   declined     the attempt failed; the place is still held: Pay again
 *   paid         registered: View ticket
 *   expired      not paid in time; the place went back
 *   no place     paid, but too late for a place: refunded
 */
export default async function OrderPage({ params }: Props) {
	const { token } = await params;
	const master = masterKey();
	const orderId = master ? readOrder(master, decodeURIComponent(token)) : null;
	if (!master || !orderId) notFound();

	const slow = await limited("ticket.view", {});
	if (slow)
		return (
			<Shell>
				<p className={styles.notice} role="alert">
					{slow.message}
				</p>
			</Shell>
		);

	// Cashfree first, so the guest sees the outcome as soon as they're back,
	// without waiting for the webhook: at most once every few seconds per
	// order, however often the page is opened or refreshes itself. It only
	// asks Cashfree; it settles nothing Cashfree hasn't (lib/settle-order.ts).
	await remembered(
		`order-check:${orderId}`,
		CHECK_EVERY_MS,
		(stored): stored is true => stored === true,
		async () => {
			await settleOrder(orderId, "return").catch(() => "retry");
			return true;
		},
	);

	const found = await asVisitor(async (tx) => {
		const rows = await tx.$queryRaw<Summary[]>`
			SELECT * FROM app.order_summary(${orderId}::uuid)`;
		const order = rows[0];
		if (!order) return null;
		const event = await tx.event.findUnique({
			where: { id: order.event_id },
			select: { ticketKeyVersion: true },
		});
		return { order, keyVersion: event?.ticketKeyVersion ?? null };
	});
	if (!found) notFound();
	const { order } = found;
	const total = formatRupees(order.total_minor);
	const eventHref = `/event/${encodeURIComponent(order.event_slug)}`;
	const email = masked(order.purchaser_email);
	let mode: "sandbox" | "production" | null = null;
	try {
		mode = cashfreeMode();
	} catch {
		mode = null;
	}

	if (order.status === "paid" && order.registration_id) {
		const ticketHref =
			found.keyVersion !== null
				? `/t/${signView(master, {
						eventId: order.event_id,
						registrationId: order.registration_id,
						version: found.keyVersion,
					})}`
				: null;
		return (
			<Shell>
				<section className={styles.card} aria-labelledby="order-title">
					<p className={styles.kicker}>Payment received · {total}</p>
					<h1 className={styles.title} id="order-title">
						You&rsquo;re registered
					</h1>
					<p className={styles.text}>
						{whatText(order)} for {order.event_title}.{" "}
						{order.quantity > 1
							? `Your ${order.quantity} passes are on their way to ${email}, one email each.`
							: `Your pass is on its way to ${email}.`}
					</p>
					{ticketHref ? (
						<Link className={styles.primary} href={ticketHref}>
							View ticket
						</Link>
					) : null}
				</section>
			</Shell>
		);
	}

	if (order.status === "paid_no_place")
		return (
			<Shell>
				<section className={styles.card} aria-labelledby="order-title">
					<p className={styles.kicker}>Payment received · {total}</p>
					<h1 className={styles.title} id="order-title">
						We couldn&rsquo;t give you a place
					</h1>
					<p className={styles.text}>
						Your payment arrived after the last place for {order.event_title}{" "}
						had gone. You&rsquo;ll get the full {total} back to the way you
						paid; banks usually take 5 to 7 working days. We&rsquo;ll email{" "}
						{email} when it&rsquo;s on its way.
					</p>
					<Link className={styles.secondary} href={eventHref}>
						Back to the event
					</Link>
				</section>
			</Shell>
		);

	if (order.status === "expired")
		return (
			<Shell>
				<section className={styles.card} aria-labelledby="order-title">
					<p className={styles.kicker}>Not paid</p>
					<h1 className={styles.title} id="order-title">
						Your reservation ran out
					</h1>
					<p className={styles.text}>
						The place we held for {order.event_title} was released after 20
						minutes without payment. Nothing was charged. If places are left,
						you can start again.
					</p>
					<Link className={styles.primary} href={eventHref}>
						Back to the event
					</Link>
				</section>
			</Shell>
		);

	// Pending: either the webhook hasn't come yet, or the attempt failed.
	const declined =
		order.last_attempt === "FAILED" || order.last_attempt === "USER_DROPPED";
	return (
		<Shell>
			<section className={styles.card} aria-labelledby="order-title">
				<p className={styles.kicker}>
					{whatText(order)} · {total}
				</p>
				<h1 className={styles.title} id="order-title">
					{declined
						? "Your payment didn't go through"
						: "Confirming your payment"}
				</h1>
				{declined ? (
					<p className={styles.text}>
						{order.last_attempt === "USER_DROPPED"
							? "The payment was cancelled before it finished."
							: "The bank or payment app turned it down."}{" "}
						Nothing was charged. Your place at {order.event_title} is held until{" "}
						<HeldUntil at={order.expires_at} />.
					</p>
				) : (
					<p className={styles.text}>
						This takes a few seconds. Keep this page open; it updates by itself.
						Your pass will also be emailed to {email}.
					</p>
				)}
				{order.payment_session_id && mode ? (
					declined ? (
						<PayAgain
							session={order.payment_session_id}
							mode={mode}
							total={total}
						/>
					) : (
						<StillChecking
							session={order.payment_session_id}
							mode={mode}
							total={total}
							email={email}
						/>
					)
				) : null}
			</section>
		</Shell>
	);
}

function HeldUntil({ at }: { at: Date }) {
	return (
		<time dateTime={at.toISOString()}>
			{new Intl.DateTimeFormat("en-IN", {
				hour: "numeric",
				minute: "2-digit",
				timeZone: "Asia/Kolkata",
				timeZoneName: "short",
			}).format(at)}
		</time>
	);
}

function Shell({ children }: { children: React.ReactNode }) {
	return (
		<>
			<SiteHeader />
			<main className={styles.page}>{children}</main>
		</>
	);
}
