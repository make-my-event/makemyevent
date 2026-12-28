import {
	financeTotals,
	formatRupees,
	salesSplit,
	percentOf,
	type SplitPart,
	PAID_HOW,
	PAID_HOW_LABELS,
	paymentMethodLabel,
	WITHDRAWAL_WAIT_HOURS,
} from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
import { ChevronDownIcon, SearchIcon } from "@/components/icons";
import { asUser } from "@/lib/db";
import empty from "../../dashboard.module.css";
import { loadManagedEvent } from "../load-event";
import { exactTime } from "../overview/time-ago";
import {
	fillDays,
	processingInfo,
	readCursor,
	recordedSums,
	salesByDay,
	ticketSums,
	TRANSACTION_ORDER,
	TRANSACTION_SELECT,
	type Transaction,
	transactionWhere,
	financeHref,
	readTxFilter,
	TX_SHOW,
	type TxShow,
	txFilterWhere,
	writeCursor,
} from "./finance-data";
import styles from "./finance.module.css";
import {
	resetEventBilling,
	resetEventPayout,
	saveBillingDetails,
	savePayoutDetails,
} from "../../payouts/payout-actions";
import { billingView, savedView } from "../../payouts/saved-view";
import { EventPayoutPanel } from "./payout-panel";
import { SalesChart } from "./sales-chart";
import { shortTime, TapLine } from "./tap-row";
import { cancelWithdrawal, requestWithdrawal } from "./withdraw-actions";
import { CancelWithdrawal, WithdrawPanel } from "./withdraw-panel";
import { refundOptions, requestRefund, retryRefund } from "./refund-actions";
import { RefundButton, RetryRefund } from "./refund-dialog";

export const metadata: Metadata = {
	title: "Finance",
	robots: { index: false, follow: false },
};

type Props = {
	params: Promise<{ event: string }>;
	searchParams: Promise<{
		before?: string | string[];
		q?: string | string[];
		show?: string | string[];
	}>;
};

/** Orders on one page of the transactions. */
const PAGE = 25;

const count = new Intl.NumberFormat("en-IN");

/**
 * Finance: what the event's paid tickets brought in, what the organizer is
 * owed, and when they can withdraw it. All money settles to MakeMyEvent
 * and is paid out on request, once the event is over.
 *
 * For the event's owner, admins and organizers, and its organization's
 * owner and admins (app.finance_access): an organization's organizers and
 * volunteers reach the event, not its money. The database holds to the same
 * rule for the orders themselves.
 *
 * Every total is one grouped read of the orders on their (event_id, status)
 * index; the list below is a page of them at a time.
 */
export default async function FinancePage({ params, searchParams }: Props) {
	const [{ event: slug }, query] = await Promise.all([params, searchParams]);
	const event = await loadManagedEvent(slug, "finance");
	const filter = readTxFilter(query);
	const filtered = filter.q !== "" || filter.show !== "all";
	const before = readCursor(
		typeof query.before === "string" ? query.before : undefined,
	);

	const {
		sums,
		recorded,
		processing,
		days,
		rows,
		payouts,
		timing,
		saved,
		billing,
		org,
		batch,
	} = await asUser(event.viewer, async (tx) => {
		const sums = await ticketSums(tx, event.id);
		const recorded = await recordedSums(tx, event.id);
		const processing = await processingInfo(tx, event.id);
		const days = await salesByDay(
			tx,
			event.id,
			event.timeZone ?? "Asia/Kolkata",
		);
		const rows = await tx.order.findMany({
			where: {
				...transactionWhere(event.id, before),
				...txFilterWhere(filter),
			},
			orderBy: [...TRANSACTION_ORDER],
			take: PAGE + 1,
			select: TRANSACTION_SELECT,
		});
		const payouts = await tx.withdrawal.findMany({
			where: { eventId: event.id },
			orderBy: { createdAt: "desc" },
			select: WITHDRAWAL_SELECT,
		});
		const [timing] = await tx.$queryRaw<
			{ opensAt: Date | null; returning: boolean }[]
		>`
						SELECT app.withdrawal_opens_at(${event.id}::uuid) AS "opensAt",
							app.paid_out_before(${event.id}::uuid) AS returning`;
		const [saved] = await tx.$queryRaw<
			{
				source: "event" | "organization" | "host";
				method: string;
				holder_name: string;
				ifsc: string | null;
				destination_hint: string;
				updated_at: Date;
			}[]
		>`SELECT source, method, holder_name, ifsc, destination_hint,
							updated_at
						FROM app.event_payout_hint(${event.id}::uuid)`;
		const [billing] = await tx.$queryRaw<
			{
				source: "event" | "organization" | "host";
				legal_name: string;
				address_line1: string;
				address_line2: string | null;
				city: string;
				state_code: string;
				postcode: string;
				gstin: string | null;
				pan_hint: string;
				billing_email: string;
				updated_at: Date;
			}[]
		>`SELECT source, legal_name, address_line1, address_line2, city,
							state_code, postcode, gstin, pan_hint, billing_email, updated_at
						FROM app.event_billing_hint(${event.id}::uuid)`;
		const org = await tx.event.findUnique({
			where: { id: event.id },
			select: { organization: { select: { name: true, handle: true } } },
		});
		// The press this event's waiting request was part of, if it was
		// asked for on the organization's page: as much of it as this
		// person may see.
		const [batch] = await tx.$queryRaw<{ events: number; amount: bigint }[]>`
						SELECT count(*)::int AS events, sum(w.amount_minor)::bigint AS amount
						FROM withdrawals w
						WHERE w.status = 'requested' AND w.batch_id = (
							SELECT batch_id FROM withdrawals
							WHERE event_id = ${event.id}::uuid AND status = 'requested')`;
		return {
			sums,
			recorded,
			processing,
			days,
			rows,
			payouts,
			timing,
			saved,
			billing,
			org: org?.organization ?? null,
			batch: batch && batch.events > 0 ? batch : null,
		};
	});

	const paidTickets = event.ticketTypes.filter((t) => t.priceMinor > 0n);
	const base = `/dashboard/${encodeURIComponent(slug)}`;

	// Nothing has a price and nothing was ever sold: nothing to show yet.
	if (paidTickets.length === 0 && sums.length === 0)
		return (
			<main>
				<h2 className={styles.srOnly}>Finance</h2>
				<div className={empty.empty}>
					<p className={empty.emptyTitle}>No paid tickets</p>
					<p className={empty.emptyBody}>
						Every ticket on this event is free. Give one a price and its sales,
						your earnings and withdrawals show here.
					</p>
					<Link className={empty.emptyAction} href={`${base}/tickets`}>
						Go to Tickets
					</Link>
				</div>
			</main>
		);

	const noPlaceOrders = sums
		.filter((s) => s.status === "paid_no_place")
		.reduce((n, s) => n + s.open, 0);
	const paidOut = payouts
		.filter((w) => w.status === "paid")
		.reduce((n, w) => n + w.amountMinor, 0n);
	const totals = financeTotals(sums, paidOut, noPlaceOrders);
	const chartDays = fillDays(days);
	const opensAt = timing?.opensAt ?? null;
	const waiting = payouts.find((w) => w.status === "requested") ?? null;
	const canWithdraw =
		event.status !== "cancelled" &&
		totals.available > 0n &&
		opensAt !== null &&
		opensAt.getTime() <= Date.now();
	const target = { slug, eventId: event.id };
	const owner = org ? `${org.name}'s` : "the host's";
	const destination = saved
		? {
				label: destinationText({
					method: saved.method,
					destinationHint: saved.destination_hint,
					ifsc: saved.ifsc,
				}),
				holder: saved.holder_name,
			}
		: null;

	const more = rows.length > PAGE;
	const shown = more ? rows.slice(0, PAGE) : rows;
	const last = shown.at(-1);

	return (
		<main className={styles.page}>
			<h2 className={styles.srOnly}>Finance</h2>

			<div className={styles.top}>
				<section className={styles.card} aria-labelledby="finance-summary">
					<header className={styles.header}>
						<h3 className={styles.title} id="finance-summary">
							Summary
						</h3>
					</header>
					<dl className={styles.tiles}>
						<Tile
							label="Ticket sales"
							value={formatRupees(totals.sales)}
							note={`${count.format(totals.places)} ${totals.places === 1 ? "ticket" : "tickets"} sold`}
						/>
						<Tile
							label="Fees you absorbed"
							value={formatRupees(totals.absorbedFees)}
							note="When you pay the fee"
						/>
						{totals.refunds.amount > 0n ? (
							<Tile
								label="Refunded"
								value={formatRupees(totals.refunds.amount)}
								note={`${formatRupees(totals.refunds.cost)} from your earnings`}
							/>
						) : null}
						<Tile
							label="Your earnings"
							value={formatRupees(totals.earnings)}
							note={
								totals.refunds.amount > 0n
									? "After fees and refunds"
									: "After those fees"
							}
						/>
						<Tile
							label="Paid out"
							value={formatRupees(totals.paidOut)}
							note="Sent to you"
						/>
						<Tile
							label="Processing"
							value={formatRupees(totals.processing)}
							note="Still with Cashfree"
						/>
						<Tile
							label="Available"
							value={formatRupees(totals.available)}
							note="Yours to withdraw"
							strong
						/>
					</dl>
					<SalesSplit parts={salesSplit(totals)} sales={totals.sales} />
					{totals.processing > 0n && processing.since ? (
						<p className={styles.timing}>
							{formatRupees(totals.processing)} from{" "}
							{count.format(processing.payments)}{" "}
							{processing.payments === 1 ? "payment is" : "payments are"} still
							with Cashfree, the oldest paid on{" "}
							{exactTime(processing.since, event.timeZone)}. Cashfree pays each
							payment out to us, usually within a few working days, and it then
							moves to Available.
						</p>
					) : null}
					{waiting ? (
						<div className={styles.withdraw}>
							<p className={styles.withdrawText}>
								{formatRupees(waiting.amountMinor)} asked for on{" "}
								{exactTime(waiting.createdAt, event.timeZone)}, to{" "}
								{destinationText(waiting)}.{" "}
								{waiting.heldUntil && waiting.heldUntil.getTime() > Date.now()
									? `A new destination: held until ${exactTime(waiting.heldUntil, event.timeZone)}, then we send it.`
									: "We email you once it's sent."}
								{batch && org ? (
									<>
										{" "}
										{batch.events > 1
											? `Part of a ${formatRupees(batch.amount)} withdrawal for ${batch.events} events, asked for on `
											: "Asked for on "}
										<Link
											className={styles.inlineLink}
											href={`/dashboard/organizations/${encodeURIComponent(org.handle)}/finance`}
										>
											{org.name}'s Finance page
										</Link>
										.
									</>
								) : null}
							</p>
							<CancelWithdrawal
								action={cancelWithdrawal.bind(null, {
									slug,
									withdrawalId: waiting.id,
								})}
								{...cancelWords(waiting.amountMinor, batch, org)}
							/>
						</div>
					) : canWithdraw && destination && billing ? (
						<WithdrawPanel
							text={`${formatRupees(totals.available)} is ready to withdraw.${
								totals.processing > 0n
									? ` ${formatRupees(totals.processing)} more is processing.`
									: ""
							}`}
							amount={formatRupees(totals.available)}
							destination={destination}
							action={requestWithdrawal.bind(null, target)}
						/>
					) : (
						<div className={styles.withdraw}>
							<p className={styles.withdrawText}>
								{canWithdraw
									? `${formatRupees(totals.available)} is ready. Add ${
											destination ? "billing" : "bank"
										} details to withdraw it.`
									: withdrawalText(
											event.status,
											totals.balance,
											totals.processing,
											opensAt,
											timing?.returning ?? false,
											totals.paidOut,
											event.timeZone,
										)}
							</p>
							<button type="button" className={styles.withdrawButton} disabled>
								Withdraw
							</button>
						</div>
					)}
					{totals.toRefund.orders > 0 ? (
						<p className={styles.refundNote}>
							{count.format(totals.toRefund.orders)}{" "}
							{totals.toRefund.orders === 1 ? "order was" : "orders were"} paid
							after the last place had gone.{" "}
							{formatRupees(totals.toRefund.amount)} goes back to{" "}
							{totals.toRefund.orders === 1 ? "that guest" : "those guests"}{" "}
							automatically and is not part of your earnings.
						</p>
					) : null}
				</section>

				<EventPayoutPanel
					bank={
						saved
							? savedView({
									method: saved.method === "upi" ? "upi" : "bank",
									holderName: saved.holder_name,
									ifsc: saved.ifsc,
									destinationHint: saved.destination_hint,
									updatedAt: saved.updated_at,
									updatedBy: null,
								})
							: null
					}
					bankSource={saved?.source ?? null}
					billing={
						billing
							? billingView({
									legalName: billing.legal_name,
									addressLine1: billing.address_line1,
									addressLine2: billing.address_line2,
									city: billing.city,
									stateCode: billing.state_code,
									postcode: billing.postcode,
									gstin: billing.gstin,
									panHint: billing.pan_hint,
									billingEmail: billing.billing_email,
									updatedAt: billing.updated_at,
									updatedBy: null,
								})
							: null
					}
					billingSource={billing?.source ?? null}
					owner={owner}
					saveBank={savePayoutDetails.bind(null, { kind: "event", ...target })}
					resetBank={resetEventPayout.bind(null, target)}
					saveBilling={saveBillingDetails.bind(null, {
						kind: "event",
						...target,
					})}
					resetBilling={resetEventBilling.bind(null, target)}
				/>
			</div>

			{payouts.length > 0 ? (
				<section className={styles.card} aria-labelledby="finance-payouts">
					<header className={styles.header}>
						<h3 className={styles.title} id="finance-payouts">
							Payouts
						</h3>
					</header>
					<PayoutTable rows={payouts} timeZone={event.timeZone} />
				</section>
			) : null}

			{chartDays.length > 1 ? (
				<section className={styles.card} aria-labelledby="finance-days">
					<header className={styles.header}>
						<h3 className={styles.title} id="finance-days">
							Sales by day
						</h3>
					</header>
					<p className={styles.cardLead}>
						Ticket sales on each day, before refunds
						{chartDays.length >= 60 ? ", for the last 60 days of sales" : ""}.
					</p>
					<SalesChart days={chartDays} />
				</section>
			) : null}

			<section className={styles.card} aria-labelledby="finance-tickets">
				<header className={styles.header}>
					<h3 className={styles.title} id="finance-tickets">
						By ticket
					</h3>
				</header>
				<TicketTable tickets={event.ticketTypes} sums={sums} />
			</section>

			<section className={styles.card} aria-labelledby="finance-orders">
				<header className={styles.header}>
					<h3 className={styles.title} id="finance-orders">
						Transactions
					</h3>
					<div className={styles.headerActions}>
						{/* Every checkout, paid or not: failed and abandoned ones too. */}
						<Link
							className={styles.headerAction}
							href={`${base}/finance/attempts`}
						>
							Payment attempts
						</Link>
						{totals.places > 0 || totals.toRefund.orders > 0 ? (
							<a
								className={styles.headerAction}
								href={`${base}/finance/export`}
								download
							>
								Download CSV
							</a>
						) : null}
					</div>
				</header>
				{totals.places > 0 || totals.toRefund.orders > 0 || filtered ? (
					<div className={styles.txTools}>
						{/* A plain GET form: the search lives in the address, so it
						    survives a reload and the Back button. */}
						{/* biome-ignore lint/a11y/useSemanticElements: <search> is not yet in React's element types; the role gives the same landmark */}
						<form
							role="search"
							className={styles.txSearch}
							action={`${base}/finance#finance-orders`}
						>
							<label className={styles.srOnly} htmlFor="finance-q">
								Search transactions
							</label>
							<SearchIcon className={styles.txSearchIcon} />
							<input
								id="finance-q"
								className={styles.txSearchInput}
								type="search"
								name="q"
								defaultValue={filter.q}
								placeholder="Name, email, order or payment ID"
								autoComplete="off"
								maxLength={100}
							/>
							{filter.show !== "all" ? (
								<input type="hidden" name="show" value={filter.show} />
							) : null}
						</form>
						<nav className={styles.txShow} aria-label="Show transactions">
							{TX_SHOW.map((show) => (
								<Link
									key={show}
									className={styles.txShowLink}
									href={financeHref(base, { q: filter.q, show })}
									aria-current={filter.show === show ? "page" : undefined}
								>
									{SHOW_LABELS[show]}
								</Link>
							))}
						</nav>
					</div>
				) : null}
				{shown.length === 0 ? (
					<p className={styles.emptyRow}>
						{filtered ? (
							<>
								No transactions match.{" "}
								<Link
									href={financeHref(base, { q: "", show: "all" })}
									className={styles.inlineLink}
								>
									Show all
								</Link>
							</>
						) : before ? (
							"No older transactions."
						) : (
							"No sales yet. Each paid order shows here once Cashfree confirms it."
						)}
					</p>
				) : (
					<>
						<TransactionTable
							rows={shown}
							timeZone={event.timeZone}
							slug={slug}
							eventId={event.id}
							refundable={event.status !== "cancelled"}
						/>
						<TransactionList
							rows={shown}
							timeZone={event.timeZone}
							slug={slug}
							eventId={event.id}
							refundable={event.status !== "cancelled"}
						/>
					</>
				)}
				{before || more ? (
					<nav className={styles.pager} aria-label="Transactions pages">
						{before ? (
							<Link
								className={styles.pagerLink}
								href={financeHref(base, filter)}
							>
								Newest
							</Link>
						) : null}
						{more && last ? (
							<Link
								className={styles.pagerLink}
								href={financeHref(base, filter, writeCursor(last))}
							>
								Older
							</Link>
						) : null}
					</nav>
				) : null}
			</section>

			{recorded.length > 0 ? (
				<section className={styles.card} aria-labelledby="finance-recorded">
					<header className={styles.header}>
						<h3 className={styles.title} id="finance-recorded">
							Recorded by your team
						</h3>
					</header>
					<p className={styles.cardLead}>
						Paid to you directly, so not in your earnings or withdrawals.
					</p>
					<RecordedTable rows={recorded} />
				</section>
			) : null}
		</main>
	);
}

const SPLIT_TONE: Record<SplitPart["key"], string | undefined> = {
	paid_out: styles.split1,
	available: styles.split2,
	processing: styles.split3,
	refunded: styles.split4,
	fees: styles.split5,
};

/**
 * Where the ticket sales went, as one bar of parts that add up to them, and
 * a legend that names each with its amount and share, so no part is told
 * by colour alone.
 */
function SalesSplit({
	parts,
	sales,
}: {
	parts: SplitPart[] | null;
	sales: bigint;
}) {
	if (!parts || parts.length === 0) return null;
	return (
		<figure className={styles.split}>
			<figcaption className={styles.splitTitle}>
				Where your {formatRupees(sales)} of ticket sales went
			</figcaption>
			<div className={styles.splitBar} aria-hidden="true">
				{parts.map((p) => (
					<span
						key={p.key}
						className={`${styles.splitPart} ${SPLIT_TONE[p.key]}`}
						style={{ flexGrow: Number(p.amount) }}
					/>
				))}
			</div>
			<ul className={styles.splitLegend}>
				{parts.map((p) => (
					<li key={p.key} className={styles.splitItem}>
						<span
							className={`${styles.splitDot} ${SPLIT_TONE[p.key]}`}
							aria-hidden="true"
						/>
						<span>{p.label}</span>
						<span className={styles.splitAmount}>
							{formatRupees(p.amount)} · {percentOf(p.amount, sales)}%
						</span>
					</li>
				))}
			</ul>
		</figure>
	);
}

const SHOW_LABELS: Record<TxShow, string> = {
	all: "All",
	processing: "Processing",
	settled: "Settled",
	refunded: "Refunded",
};

function Tile({
	label,
	value,
	note,
	strong = false,
}: {
	label: string;
	value: string;
	note: string;
	strong?: boolean;
}) {
	return (
		<div
			className={strong ? `${styles.tile} ${styles.tileStrong}` : styles.tile}
		>
			<dt className={styles.tileLabel}>{label}</dt>
			<dd className={styles.tileValue}>{value}</dd>
			<dd className={styles.tileNote}>{note}</dd>
		</div>
	);
}

/**
 * The cancel popup's words. A request that was part of a press on the
 * organization's page says that only this event comes out of it.
 */
function cancelWords(
	amount: bigint,
	batch: { events: number; amount: bigint } | null,
	org: { name: string; handle: string } | null,
): { title: string; body: React.ReactNode; confirmLabel: string } {
	const sum = formatRupees(amount);
	if (!batch || !org)
		return {
			title: `Cancel the ${sum} withdrawal?`,
			body: "Nothing is sent. The money stays yours and is ready to withdraw again.",
			confirmLabel: `Cancel ${sum} withdrawal`,
		};
	const others = batch.events - 1;
	return {
		title: "Cancel this event's withdrawal?",
		body: (
			<>
				{sum} from this event comes out of it.{" "}
				{others > 0
					? `The other ${others} ${others === 1 ? "event" : "events"} (${formatRupees(batch.amount - amount)}) ${others === 1 ? "is" : "are"} still sent. `
					: "Anything else asked for with it is still sent. "}
				To cancel all of it, use{" "}
				<Link
					className={styles.inlineLink}
					href={`/dashboard/organizations/${encodeURIComponent(org.handle)}/finance`}
				>
					{org.name}'s Finance page
				</Link>
				.
			</>
		),
		confirmLabel: `Cancel ${sum} for this event`,
	};
}

/** Why the organizer can't withdraw yet, in words. */
function withdrawalText(
	status: string,
	balance: bigint,
	processing: bigint,
	opensAt: Date | null,
	returning: boolean,
	paidOut: bigint,
	timeZone: string | null,
): string {
	if (status === "cancelled")
		return "This event is cancelled. Withdrawals are held while guests are refunded.";
	if (balance <= 0n)
		return paidOut > 0n
			? "Everything this event earned has been paid out."
			: "Nothing to withdraw yet.";
	if (!opensAt) return "You can withdraw once the event is over.";
	if (opensAt.getTime() <= Date.now() && processing > 0n)
		return `No balance in your wallet yet: ${formatRupees(processing)} is processing. You can withdraw it once Cashfree pays it out to us, usually within a few working days.`;
	const hours = returning
		? WITHDRAWAL_WAIT_HOURS.returning
		: WITHDRAWAL_WAIT_HOURS.first;
	return `You can withdraw from ${exactTime(opensAt, timeZone)}, ${
		hours === 24 ? "a day" : `${hours / 24} days`
	} after the event ends${returning ? "" : " (a first payout waits longer)"}.`;
}

const WITHDRAWAL_SELECT = {
	id: true,
	amountMinor: true,
	method: true,
	destinationHint: true,
	ifsc: true,
	heldUntil: true,
	status: true,
	utr: true,
	reason: true,
	createdAt: true,
	decidedAt: true,
} as const;

type Payout = {
	id: string;
	amountMinor: bigint;
	method: string;
	destinationHint: string;
	ifsc: string | null;
	heldUntil: Date | null;
	status: string;
	utr: string | null;
	reason: string | null;
	createdAt: Date;
	decidedAt: Date | null;
};

/** "Bank account ••••2222 · HDFC0001234" or "UPI ID as••••@okhdfcbank". */
function destinationText(d: {
	method: string;
	destinationHint: string;
	ifsc: string | null;
}): string {
	return d.method === "upi"
		? `UPI ID ${d.destinationHint}`
		: `bank account ${d.destinationHint}${d.ifsc ? ` · ${d.ifsc}` : ""}`;
}

const PAYOUT_STATUS: Record<string, string> = {
	requested: "Asked for",
	paid: "Sent",
	rejected: "Not sent",
	cancelled: "Cancelled",
};

function PayoutTable({
	rows,
	timeZone,
}: {
	rows: readonly Payout[];
	timeZone: string | null;
}) {
	return (
		<section
			className={styles.scroll}
			aria-label="Payouts table"
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls sideways must take focus so a keyboard can scroll it (WCAG 2.1.1)
			tabIndex={0}
		>
			<table className={`${styles.table} ${styles.payouts}`}>
				<thead>
					<tr className={styles.head}>
						<th scope="col">Asked for</th>
						<th scope="col" className={styles.end}>
							Amount
						</th>
						<th scope="col">To</th>
						<th scope="col">Status</th>
						<th scope="col">Reference</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((w) => {
						const held =
							w.status === "requested" &&
							w.heldUntil !== null &&
							w.heldUntil.getTime() > Date.now();
						return (
							<tr key={w.id} className={styles.row}>
								<td className={styles.when}>
									{exactTime(w.createdAt, timeZone)}
								</td>
								<td
									data-label="Amount"
									className={`${styles.end} ${styles.num}`}
								>
									{formatRupees(w.amountMinor)}
								</td>
								<td data-label="To">{destinationText(w)}</td>
								<td data-label="Status">
									<span
										className={
											w.status === "rejected"
												? `${styles.status} ${styles.refund}`
												: styles.status
										}
									>
										{held ? "Held" : (PAYOUT_STATUS[w.status] ?? w.status)}
									</span>
									{held && w.heldUntil ? (
										<span className={styles.caption}>
											Until {exactTime(w.heldUntil, timeZone)}
										</span>
									) : w.decidedAt ? (
										<span className={styles.caption}>
											{exactTime(w.decidedAt, timeZone)}
										</span>
									) : null}
								</td>
								<td data-label="Reference">
									{w.utr ? (
										<span className={styles.num} title="Bank reference (UTR)">
											{w.utr}
										</span>
									) : w.reason ? (
										<span className={styles.reason}>{w.reason}</span>
									) : (
										"—"
									)}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</section>
	);
}

function TicketTable({
	tickets,
	sums,
}: {
	tickets: readonly { id: string; name: string; priceMinor: bigint }[];
	sums: readonly {
		ticketTypeId: string;
		status: string;
		places: number;
		sales: bigint;
		share: bigint;
		refundCost?: bigint;
	}[];
}) {
	// Paid tickets, and any ticket that sold before it was made free.
	const rows = tickets
		.map((ticket) => {
			const paid = sums.filter(
				(s) => s.ticketTypeId === ticket.id && s.status === "paid",
			);
			return {
				...ticket,
				places: paid.reduce((n, s) => n + s.places, 0),
				sales: paid.reduce((n, s) => n + s.sales, 0n),
				share: paid.reduce((n, s) => n + s.share - (s.refundCost ?? 0n), 0n),
			};
		})
		.filter((t) => t.priceMinor > 0n || t.places > 0);

	return (
		<div className={styles.scroll}>
			<table className={styles.table}>
				<thead>
					<tr className={styles.head}>
						<th scope="col">Ticket</th>
						<th scope="col" className={styles.end}>
							Sold
						</th>
						<th scope="col" className={styles.end}>
							Price
						</th>
						<th scope="col" className={styles.end}>
							Sales
						</th>
						<th scope="col" className={styles.end}>
							Your earnings
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((t) => (
						<tr key={t.id} className={styles.row}>
							<th scope="row" className={styles.rowName}>
								{t.name}
							</th>
							<td data-label="Sold" className={`${styles.end} ${styles.num}`}>
								{count.format(t.places)}
							</td>
							<td data-label="Price" className={`${styles.end} ${styles.num}`}>
								{t.priceMinor > 0n ? formatRupees(t.priceMinor) : "Free"}
							</td>
							<td data-label="Sales" className={`${styles.end} ${styles.num}`}>
								{formatRupees(t.sales)}
							</td>
							<td
								data-label="Your earnings"
								className={`${styles.end} ${styles.num}`}
							>
								{formatRupees(t.share)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/** Where an order's refunds stand, in words: null when it has none. */
function refundState(o: Transaction): { label: string; alert: boolean } | null {
	const latest = o.refunds[0];
	const all = o.refundedPlaces >= o.quantity;
	if (o.status === "paid_no_place")
		return all && latest?.status === "succeeded"
			? { label: "Refunded", alert: false }
			: latest?.status === "failed"
				? { label: "Refund failed", alert: true }
				: { label: all ? "Refunding" : "To be refunded", alert: true };
	if (!latest) return null;
	if (latest.status === "failed")
		return { label: "Refund failed", alert: true };
	if (latest.status === "pending")
		return {
			label: latest.cfStatus === "ONHOLD" ? "Refund on hold" : "Refunding",
			alert: latest.cfStatus === "ONHOLD",
		};
	return {
		label: all ? "Refunded" : `${o.refundedPlaces} of ${o.quantity} refunded`,
		alert: false,
	};
}

/** Refund, or Retry for a refund that failed, where either applies. */
function RefundAction({
	o,
	slug,
	eventId,
	refundable,
}: {
	o: Transaction;
	slug: string;
	eventId: string;
	refundable: boolean;
}) {
	const latest = o.refunds[0];
	if (latest?.status === "failed")
		return (
			<RetryRefund
				action={retryRefund.bind(null, { slug, refundId: latest.id })}
			/>
		);
	if (
		o.status !== "paid_no_place" &&
		refundable &&
		o.totalMinor > 0n &&
		o.refundedPlaces < o.quantity
	)
		return (
			<RefundButton
				label={o.purchaserName}
				load={refundOptions.bind(null, eventId, o.id)}
				action={requestRefund.bind(null, { slug, eventId, orderId: o.id })}
			/>
		);
	return null;
}

/**
 * Phones: one short row per order (who, how much, when, which ticket, its
 * state) that opens in place to the rest, instead of a tall card each.
 * Ten fit on a screen. A native disclosure, so it opens by keyboard and a
 * screen reader hears it as one, with no script. Computers get the table.
 */
function TransactionList({
	rows,
	timeZone,
	slug,
	eventId,
	refundable,
}: {
	rows: readonly Transaction[];
	timeZone: string | null;
	slug: string;
	eventId: string;
	refundable: boolean;
}) {
	return (
		<ul className={styles.tapList} aria-label="Transactions">
			{rows.map((o) => {
				const fees = o.gatewayFeeMinor + o.platformFeeMinor;
				const noPlace = o.status === "paid_no_place";
				const refund = refundState(o);
				const latest = o.refunds[0];
				// A refund's state first; otherwise where the money is.
				const status =
					refund?.label ??
					(o.totalMinor === 0n
						? "Free"
						: o.settledAt
							? "Settled"
							: "Processing");
				const method = paymentMethodLabel(o.paymentMethod);
				return (
					<li key={o.id} className={styles.tapItem}>
						<details className={styles.tap}>
							<summary className={styles.tapSummary}>
								<span className={styles.tapName}>{o.purchaserName}</span>
								<span className={styles.tapAmount}>
									{formatRupees(o.totalMinor)}
								</span>
								<span className={styles.tapMeta}>
									{shortTime(o.paidAt ?? o.createdAt, timeZone)} ·{" "}
									{o.ticketType.name}
									{o.quantity > 1 ? ` × ${count.format(o.quantity)}` : ""}
								</span>
								<span className={styles.tapState}>
									<span
										className={
											refund?.alert
												? `${styles.status} ${styles.refund}`
												: styles.status
										}
									>
										{status}
									</span>
									<ChevronDownIcon className={styles.tapChevron} />
								</span>
							</summary>
							<dl className={styles.tapBody}>
								<TapLine label="Email" value={o.purchaserEmail} />
								<TapLine
									label="Guest paid"
									value={`${formatRupees(o.totalMinor)}${method ? ` · ${method}` : ""}`}
								/>
								<TapLine
									label="Fees"
									value={`${formatRupees(fees)} · ${o.feePaidBy === "guest" ? "guest paid" : "from you"}`}
								/>
								<TapLine
									label="Your share"
									value={
										noPlace
											? "—"
											: `${formatRupees(o.organizerShareMinor - o.refundedOrganizerMinor)}${o.refundedOrganizerMinor > 0n ? " after refunds" : ""}`
									}
								/>
								{o.couponCode ? (
									<TapLine label="Code" value={o.couponCode} />
								) : null}
								{o.refundedMinor > 0n ? (
									<TapLine
										label="Refunded"
										value={`${formatRupees(o.refundedMinor)} ${
											latest?.status === "failed"
												? "set aside"
												: latest?.status === "pending"
													? "on its way back"
													: "back"
										}`}
									/>
								) : null}
								<TapLine
									label="Money"
									value={
										o.settledAt
											? `Settled ${exactTime(o.settledAt, timeZone)}`
											: "Processing with Cashfree"
									}
								/>
								{o.cfPaymentId ? (
									<TapLine label="Payment ID" value={o.cfPaymentId} mono />
								) : null}
							</dl>
							<div className={styles.tapActions}>
								<RefundAction
									o={o}
									slug={slug}
									eventId={eventId}
									refundable={refundable}
								/>
							</div>
						</details>
					</li>
				);
			})}
		</ul>
	);
}

function TransactionTable({
	rows,
	timeZone,
	slug,
	eventId,
	refundable,
}: {
	rows: readonly Transaction[];
	timeZone: string | null;
	slug: string;
	eventId: string;
	/** Not on a cancelled event: everyone there is refunded automatically. */
	refundable: boolean;
}) {
	return (
		<section
			className={styles.scroll}
			aria-label="Transactions table"
			data-wide-only
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls sideways must take focus so a keyboard can scroll it (WCAG 2.1.1)
			tabIndex={0}
		>
			<table className={`${styles.table} ${styles.wide}`}>
				<thead>
					<tr className={styles.head}>
						<th scope="col">Date</th>
						<th scope="col">Buyer</th>
						<th scope="col">Ticket</th>
						<th scope="col" className={styles.end}>
							Qty
						</th>
						<th scope="col" className={styles.end}>
							Guest paid
						</th>
						<th scope="col" className={styles.end}>
							Fees
						</th>
						<th scope="col" className={styles.end}>
							Your share
						</th>
						<th scope="col">Status</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((o) => {
						const fees = o.gatewayFeeMinor + o.platformFeeMinor;
						const noPlace = o.status === "paid_no_place";
						const refund = refundState(o);
						const latest = o.refunds[0];
						return (
							<tr key={o.id} className={styles.row}>
								<td className={styles.when}>
									{exactTime(o.paidAt ?? o.createdAt, timeZone)}
								</td>
								<td className={styles.buyer}>
									<span className={styles.name} title={o.purchaserName}>
										{o.purchaserName}
									</span>
									<span className={styles.email} title={o.purchaserEmail}>
										{o.purchaserEmail}
									</span>
								</td>
								<td
									data-label="Ticket"
									className={styles.ticket}
									title={o.ticketType.name}
								>
									{o.ticketType.name}
									{o.couponCode ? (
										<span className={styles.caption}>Code {o.couponCode}</span>
									) : null}
								</td>
								<td data-label="Qty" className={`${styles.end} ${styles.num}`}>
									{count.format(o.quantity)}
								</td>
								<td
									data-label="Guest paid"
									className={`${styles.end} ${styles.num}`}
								>
									{formatRupees(o.totalMinor)}
									{o.paymentMethod ? (
										<span className={styles.caption}>
											{paymentMethodLabel(o.paymentMethod)}
										</span>
									) : null}
								</td>
								<td data-label="Fees" className={`${styles.end} ${styles.num}`}>
									{formatRupees(fees)}
									<span className={styles.caption}>
										{o.feePaidBy === "guest" ? "Guest paid" : "From you"}
									</span>
								</td>
								<td
									data-label="Your share"
									className={`${styles.end} ${styles.num}`}
								>
									{noPlace
										? "—"
										: formatRupees(
												o.organizerShareMinor - o.refundedOrganizerMinor,
											)}
									{!noPlace && o.refundedOrganizerMinor > 0n ? (
										<span className={styles.caption}>After refunds</span>
									) : null}
								</td>
								<td data-label="Status">
									<span
										className={
											refund?.alert
												? `${styles.status} ${styles.refund}`
												: styles.status
										}
									>
										{refund?.label ?? (o.totalMinor === 0n ? "Free" : "Paid")}
									</span>
									{o.refundedMinor > 0n ? (
										<span className={styles.caption}>
											{formatRupees(o.refundedMinor)}{" "}
											{latest?.status === "failed"
												? "set aside"
												: latest?.status === "pending"
													? "on its way back"
													: "back"}
										</span>
									) : null}
									<span className={styles.caption}>
										{o.settledAt
											? `Settled ${exactTime(o.settledAt, timeZone)}`
											: "Processing"}
									</span>
									{o.cfPaymentId ? (
										<span
											className={styles.caption}
											title="Cashfree payment ID"
										>
											{o.cfPaymentId}
										</span>
									) : null}
									{latest?.status === "failed" ? (
										<RetryRefund
											action={retryRefund.bind(null, {
												slug,
												refundId: latest.id,
											})}
										/>
									) : !noPlace &&
										refundable &&
										o.totalMinor > 0n &&
										o.refundedPlaces < o.quantity ? (
										<RefundButton
											label={o.purchaserName}
											load={refundOptions.bind(null, eventId, o.id)}
											action={requestRefund.bind(null, {
												slug,
												eventId,
												orderId: o.id,
											})}
										/>
									) : null}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</section>
	);
}

function RecordedTable({
	rows,
}: {
	rows: readonly { how: string; guests: number; amount: bigint }[];
}) {
	// In the order the guest form offers them.
	const ordered = PAID_HOW.flatMap((how) => {
		const row = rows.find((r) => r.how === how);
		return row ? [{ ...row, label: PAID_HOW_LABELS[how] }] : [];
	});
	return (
		<div className={styles.scroll}>
			<table className={styles.table}>
				<thead>
					<tr className={styles.head}>
						<th scope="col">How</th>
						<th scope="col" className={styles.end}>
							Guests
						</th>
						<th scope="col" className={styles.end}>
							Amount
						</th>
					</tr>
				</thead>
				<tbody>
					{ordered.map((r) => (
						<tr key={r.how} className={styles.row}>
							<th scope="row" className={styles.rowName}>
								{r.label}
							</th>
							<td data-label="Guests" className={`${styles.end} ${styles.num}`}>
								{count.format(r.guests)}
							</td>
							<td data-label="Amount" className={`${styles.end} ${styles.num}`}>
								{r.how === "complimentary" ? "—" : formatRupees(r.amount)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
