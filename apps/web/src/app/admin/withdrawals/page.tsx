import { formatRupees } from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import styles from "@/app/dashboard/payouts/payouts.module.css";
import { asUser } from "@/lib/db";
import { requireUser } from "@/lib/require-user";
import {
	payWithdrawal,
	payWithdrawalBatch,
	rejectWithdrawal,
	rejectWithdrawalBatch,
	revealWithdrawal,
} from "./actions";
import { SendWithdrawal } from "./decide";
import admin from "./admin.module.css";

export const metadata: Metadata = {
	title: "Withdrawals",
	robots: { index: false, follow: false },
};

const HERE = "/admin/withdrawals";

type Row = {
	id: string;
	event_title: string;
	event_slug: string;
	organization_name: string | null;
	requested_by_email: string | null;
	amount_minor: bigint;
	method: string;
	holder_name: string;
	ifsc: string | null;
	destination_hint: string;
	pan_hint: string | null;
	new_destination: boolean;
	held_until: Date | null;
	status: string;
	utr: string | null;
	reason: string | null;
	created_at: Date;
	decided_at: Date | null;
	batch_id: string | null;
};

const when = new Intl.DateTimeFormat("en-IN", {
	timeZone: "Asia/Kolkata",
	dateStyle: "medium",
	timeStyle: "short",
});

const STATUS: Record<string, string> = {
	paid: "Sent",
	rejected: "Not sent",
	cancelled: "Cancelled",
};

/** Where a request goes, as one transfer needs it the same for all. */
function destinationOf(r: Row): string {
	return [r.method, r.destination_hint, r.ifsc, r.holder_name, r.pan_hint].join(
		"|",
	);
}

/**
 * The requests to send, as transfers: a press's batch is one, with one
 * reference, when everything in it goes to the same place; otherwise (an
 * event with details of its own) each request is its own.
 */
function transfers(open: readonly Row[]): Row[][] {
	const batches = new Map<string, Row[]>();
	const out: Row[][] = [];
	for (const r of open) {
		if (!r.batch_id) {
			out.push([r]);
			continue;
		}
		const list = batches.get(r.batch_id);
		if (list) list.push(r);
		else {
			const fresh = [r];
			batches.set(r.batch_id, fresh);
			out.push(fresh);
		}
	}
	return out.flatMap((group) =>
		group.length > 1 &&
		group.every((r) => destinationOf(r) === destinationOf(group[0] as Row))
			? [group]
			: group.map((r) => [r]),
	);
}

/** Decided rows per page of "Show more". */
const DECIDED_PAGE = 50;
const DECIDED_MAX = 1000;

type Props = { searchParams: Promise<{ decided?: string | string[] }> };

/**
 * MakeMyEvent's side of withdrawals: what organizers asked for, oldest
 * first, one row per transfer; Send opens the details, Reveal (logged),
 * the bank reference and Mark sent. Then what was decided, newest first.
 * Platform admins only, with both sign-in steps; to anyone else this page
 * doesn't exist.
 */
export default async function AdminWithdrawalsPage({ searchParams }: Props) {
	const query = await searchParams;
	const asked = Number(typeof query.decided === "string" ? query.decided : "");
	const shownDecided = Number.isInteger(asked)
		? Math.min(Math.max(asked, DECIDED_PAGE), DECIDED_MAX)
		: DECIDED_PAGE;
	const user = await requireUser(HERE, "people");
	const read = await asUser(user, async (tx) => {
		const [me] = await tx.$queryRaw<{ ok: boolean }[]>`
			SELECT app.is_platform_admin() AS ok`;
		if (!me?.ok) return null;
		const rows = await tx.$queryRaw<Row[]>`
			SELECT * FROM app.admin_withdrawals() WHERE status = 'requested'
			ORDER BY created_at`;
		const decided = await tx.$queryRaw<DecidedRow[]>`
			SELECT * FROM app.admin_decided_withdrawals(${shownDecided + 1}::int)`;
		return { rows, decided };
	});
	if (!read) notFound();

	const now = Date.now();
	const groups = transfers(read.rows);
	const total = read.rows.reduce((n, r) => n + r.amount_minor, 0n);
	const moreDecided = read.decided.length > shownDecided;
	const decided = groupDecided(read.decided.slice(0, shownDecided));

	return (
		<main className={admin.page}>
			<h1 className={styles.pageTitle}>Withdrawals</h1>

			<section className={styles.card} aria-labelledby="open-withdrawals">
				<div className={styles.cardHead}>
					<h2 className={styles.title} id="open-withdrawals">
						To send
					</h2>
					{groups.length > 0 ? (
						<p className={admin.total}>
							<span className={styles.mono}>{formatRupees(total)}</span> across{" "}
							{groups.length} {groups.length === 1 ? "request" : "requests"}
						</p>
					) : null}
				</div>
				{groups.length === 0 ? (
					<p className={styles.empty}>Nothing to send.</p>
				) : (
					<table className={admin.table}>
						<thead>
							<tr>
								<th scope="col">Asked for</th>
								<th scope="col">Organizer / event</th>
								<th scope="col" className={admin.end}>
									Amount
								</th>
								<th scope="col">To</th>
								<th scope="col">Status</th>
								<th scope="col">
									<span className={styles.srOnly}>Action</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{groups.map((group) => (
								<OpenRow key={group[0]?.id} group={group} now={now} />
							))}
						</tbody>
					</table>
				)}
			</section>

			<section className={styles.card} aria-labelledby="decided-withdrawals">
				<div className={styles.cardHead}>
					<h2 className={styles.title} id="decided-withdrawals">
						Decided
					</h2>
				</div>
				{decided.length === 0 ? (
					<p className={styles.empty}>None yet.</p>
				) : (
					<table className={admin.table}>
						<thead>
							<tr>
								<th scope="col">Decided</th>
								<th scope="col">Organizer / event</th>
								<th scope="col" className={admin.end}>
									Amount
								</th>
								<th scope="col">To</th>
								<th scope="col">Status</th>
								<th scope="col">Reference</th>
							</tr>
						</thead>
						<tbody>
							{decided.map((d) => (
								<tr key={d.key}>
									<td data-label="Decided" className={admin.when}>
										{d.decidedAt ? when.format(d.decidedAt) : "—"}
									</td>
									<td data-label="Organizer / event" className={admin.who}>
										{d.who}
									</td>
									<td
										data-label="Amount"
										className={`${admin.end} ${admin.amount} ${styles.mono}`}
									>
										{formatRupees(d.amount)}
									</td>
									<td data-label="To" className={admin.to}>
										<span className={styles.mono}>{d.to}</span>
									</td>
									<td data-label="Status" className={admin.statusCell}>
										<span
											className={
												d.status === "rejected"
													? `${admin.status} ${admin.statusAlert}`
													: admin.status
											}
										>
											{STATUS[d.status] ?? d.status}
										</span>
									</td>
									<td data-label="Reference" className={admin.to}>
										{d.utr ? (
											<span
												className={styles.mono}
												title="Bank reference (UTR)"
											>
												{d.utr}
											</span>
										) : d.reason ? (
											<span className={admin.reasonText}>{d.reason}</span>
										) : (
											<span className={admin.noRef}>—</span>
										)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
				{moreDecided ? (
					<Link
						className={admin.more}
						href={`${HERE}?decided=${shownDecided + DECIDED_PAGE}`}
						scroll={false}
					>
						Show more
					</Link>
				) : null}
			</section>
		</main>
	);
}

/** One transfer to send: a row, and Send for the popup with the rest. */
function OpenRow({ group, now }: { group: Row[]; now: number }) {
	const r = group[0] as Row;
	const batch = group.length > 1 ? r.batch_id : null;
	const amount = group.reduce((n, w) => n + w.amount_minor, 0n);
	const held = group.some(
		(w) => w.held_until !== null && w.held_until.getTime() > now,
	);
	const heldUntil = group
		.map((w) => w.held_until)
		.filter((at): at is Date => at !== null)
		.sort((a, b) => b.getTime() - a.getTime())[0];
	const target = { id: r.id, slug: r.event_slug };
	const who = batch
		? `${r.organization_name ?? "Organization"} · ${group.length} events`
		: r.organization_name
			? `${r.organization_name} · ${r.event_title}`
			: r.event_title;
	const to = `${r.method === "upi" ? "UPI" : "Bank"} ${r.destination_hint}`;

	const details = (
		<>
			{batch ? (
				<ul className={admin.members}>
					{group.map((w) => (
						<li key={w.id}>
							<Link
								href={`/dashboard/${encodeURIComponent(w.event_slug)}/finance`}
							>
								{w.event_title}
							</Link>
							<span className={styles.mono}>
								{formatRupees(w.amount_minor)}
							</span>
						</li>
					))}
				</ul>
			) : null}
			<dl className={styles.details}>
				{batch ? null : (
					<>
						<dt>Event</dt>
						<dd>
							<Link
								href={`/dashboard/${encodeURIComponent(r.event_slug)}/finance`}
							>
								{r.event_title}
							</Link>
						</dd>
					</>
				)}
				<dt>To</dt>
				<dd>
					{r.method === "upi" ? "UPI " : "Bank account "}
					<span className={styles.mono}>{r.destination_hint}</span>
					{r.ifsc ? (
						<>
							{" · "}
							<span className={styles.mono}>{r.ifsc}</span>
						</>
					) : null}
				</dd>
				<dt>Name on account</dt>
				<dd>{r.holder_name}</dd>
				<dt>PAN</dt>
				<dd className={styles.mono}>{r.pan_hint ?? "—"}</dd>
				<dt>Asked by</dt>
				<dd>
					{r.requested_by_email ?? "—"}, {when.format(r.created_at)}
				</dd>
				<dt>Destination</dt>
				<dd>
					{group.some((w) => w.new_destination)
						? held && heldUntil
							? `New: held until ${when.format(heldUntil)}`
							: "New: hold ended"
						: "Their saved payout details"}
				</dd>
			</dl>
		</>
	);

	return (
		<tr>
			<td data-label="Asked for" className={admin.when}>
				{when.format(r.created_at)}
			</td>
			<td data-label="Organizer / event" className={admin.who}>
				{who}
			</td>
			<td
				data-label="Amount"
				className={`${admin.end} ${admin.amount} ${styles.mono}`}
			>
				{formatRupees(amount)}
			</td>
			<td data-label="To" className={admin.to}>
				<span className={styles.mono}>{to}</span>
			</td>
			<td data-label="Status" className={admin.statusCell}>
				<span
					className={
						held ? `${admin.status} ${admin.statusHeld}` : admin.status
					}
				>
					{held ? "Held" : "Ready"}
				</span>
				{held && heldUntil ? (
					<span className={admin.caption}>Until {when.format(heldUntil)}</span>
				) : null}
			</td>
			<td className={admin.action}>
				<SendWithdrawal
					title={`Send ${formatRupees(amount)}`}
					details={details}
					held={held}
					amount={formatRupees(amount)}
					reveal={revealWithdrawal.bind(null, r.id)}
					pay={
						batch
							? payWithdrawalBatch.bind(null, batch)
							: payWithdrawal.bind(null, target)
					}
					reject={
						batch
							? rejectWithdrawalBatch.bind(null, batch)
							: rejectWithdrawal.bind(null, target)
					}
				/>
			</td>
		</tr>
	);
}

type DecidedRow = {
	id: string;
	batch_id: string | null;
	event_title: string;
	organization_name: string | null;
	amount_minor: bigint;
	method: string;
	destination_hint: string;
	status: string;
	utr: string | null;
	reason: string | null;
	decided_at: Date | null;
};

/** Decided requests, a batch decided together as one row. */
function groupDecided(rows: readonly DecidedRow[]) {
	const out: {
		key: string;
		who: string;
		amount: bigint;
		to: string;
		status: string;
		utr: string | null;
		reason: string | null;
		decidedAt: Date | null;
		events: number;
	}[] = [];
	const byBatch = new Map<string, (typeof out)[number]>();
	for (const r of rows) {
		const to = `${r.method === "upi" ? "UPI" : "Bank"} ${r.destination_hint}`;
		const key = r.batch_id
			? `${r.batch_id}:${r.status}:${r.utr ?? ""}:${to}`
			: null;
		const found = key ? byBatch.get(key) : undefined;
		if (found) {
			found.amount += r.amount_minor;
			found.events += 1;
			found.who = `${r.organization_name ?? "Organization"} · ${found.events} events`;
			continue;
		}
		const row = {
			key: key ?? r.id,
			who: r.organization_name
				? `${r.organization_name} · ${r.event_title}`
				: r.event_title,
			amount: r.amount_minor,
			to,
			status: r.status,
			utr: r.utr,
			reason: r.reason,
			decidedAt: r.decided_at,
			events: 1,
		};
		out.push(row);
		if (key) byBatch.set(key, row);
	}
	return out;
}
