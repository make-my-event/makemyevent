import {
	type Answer,
	answerText,
	type FeePaidBy,
	type FormField,
	feeFor,
	formatRupees,
	readForm,
	renderPass,
} from "@makemyevent/core";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/site-header";
import { asVisitor } from "@/lib/db";
import { whereText } from "@/lib/event-text";
import { designOf, eventPassValues, passImage } from "@/lib/pass";
import { PAGE_PASS_FONTS } from "@/lib/pass-fonts";
import { masterKey, readView, signPass } from "@/lib/pass-token";
import { qrModules, qrSvg } from "@/lib/qr";
import { limited } from "@/lib/rate-limit";
import { applicationView } from "@/lib/application-view";
import { ApplyAgain } from "./apply-again";
import { CopyCode } from "./copy-code";
import { CancelSelf } from "./cancel-self";
import { OfferClaim } from "./offer-claim";
import { ShowCode } from "./show-code";
import { TransferSelf } from "./transfer-self";
import styles from "./ticket.module.css";

export const metadata: Metadata = {
	title: "Your ticket",
	robots: { index: false, follow: false },
	referrer: "no-referrer",
};

type Props = { params: Promise<{ token: string }> };

/** What app.ticket_view returns (the ticket_view migration). */
type View = {
	attendeeName: string;
	ticketCode: string;
	status:
		| "confirmed"
		| "waitlisted"
		| "cancelled"
		| "pending"
		| "rejected"
		| string;
	ticketName: string;
	/** Group Guests: their group while groups are on (20270103090000). */
	group?: string | null;
	design: {
		base: string;
		accent: string | null;
		layers: unknown;
		image?: string | null;
		tone?: string | null;
	} | null;
	event: {
		title: string;
		startsAt: string | null;
		endsAt: string | null;
		timeZone: string | null;
		format: string;
		venueName: string | null;
		venueAddress: string | null;
		keyVersion: number;
		/** A sub-event's main event (20270123090000). */
		partOf?: string | null;
	};
	questions: unknown[];
	answers: Record<string, { value: unknown; otherText: string | null }>;
};

function offerUntil(moment: Date, zone: string | null): string {
	return new Intl.DateTimeFormat("en-IN", {
		weekday: "short",
		day: "numeric",
		month: "short",
		hour: "numeric",
		minute: "2-digit",
		timeZone: zone ?? "Asia/Kolkata",
		timeZoneName: "short",
	}).format(moment);
}

/** A day after the event ends, the code no longer lets anyone in. */
const AFTER_MS = 24 * 60 * 60 * 1000;

function endedAt(event: View["event"]): number | null {
	const last = event.endsAt ?? event.startsAt;
	return last ? new Date(last).getTime() + AFTER_MS : null;
}

/**
 * A guest's ticket, from the signed link in their pass email: the pass in
 * its ticket's design, the ticket code to copy, and when and where. Anyone
 * with the link sees it, as anyone with the email does; the link only
 * shows the ticket, and the code on it lets them in.
 *
 *   ┌ the pass, large ───────────────────────┐ ┌ Ticket code [Copy] ┐
 *   │                                        │ │ When, where        │
 *   └────────────────────────────────────────┘ └────────────────────┘
 *
 * The pass's own code is small on a phone: "Show code to scan" opens it
 * large, for the door. A day after the event, cancelled, or reissued: the pass
 * stays, its code is retired, and the page says why.
 */
export default async function TicketPage({ params }: Props) {
	const { token } = await params;
	const master = masterKey();
	const claims = master ? readView(master, decodeURIComponent(token)) : null;
	if (!master || !claims) notFound();

	const slow = await limited("ticket.view", {});
	if (slow)
		return (
			<Shell>
				<p className={styles.notice} role="alert">
					{slow.message}
				</p>
			</Shell>
		);

	const view = await asVisitor(async (tx) => {
		const rows = await tx.$queryRaw<{ v: View | null }[]>`
			SELECT app.ticket_view(${claims.registrationId}::uuid, ${claims.eventId}::uuid) AS v`;
		return rows[0]?.v ?? null;
	});
	if (!view) notFound();

	// On the waiting list and offered a place: until when, and its price.
	type Offer = {
		offer_expires_at: Date;
		lapsed: boolean;
		price_minor: bigint;
		fee_paid_by: FeePaidBy;
	};
	const offer =
		view.status === "waitlisted"
			? ((
					await asVisitor(
						(tx) =>
							tx.$queryRaw<Offer[]>`
							SELECT * FROM app.offer_view(${claims.registrationId}::uuid, ${claims.eventId}::uuid)`,
					)
				)[0] ?? null)
			: null;
	const offerLive = offer !== null && !offer.lapsed;

	// An application (Needs approval): waiting, rejected, or accepted and
	// to be paid for, which is an offer like the waiting list's.
	const application =
		view.status === "pending" ||
		view.status === "rejected" ||
		view.status === "waitlisted"
			? await applicationView(claims.registrationId, claims.eventId)
			: null;
	const accepted =
		view.status === "waitlisted" && Boolean(application?.approved);

	const reissued = view.event.keyVersion !== claims.version;

	// Whether they can cancel it here (app.can_cancel_self): free or
	// complimentary, or waiting, before the event starts and check-in.
	const cancellable =
		!reissued &&
		view.status !== "cancelled" &&
		((
			await asVisitor(
				(tx) =>
					tx.$queryRaw<{ ok: boolean | null }[]>`
					SELECT app.can_cancel_self(${claims.registrationId}::uuid, ${claims.eventId}::uuid) AS ok`,
			)
		)[0]?.ok ??
			false);
	// Whether they can pass it on here (app.transfer_state): a ticket with
	// Transfers on, before the event starts and check-in; and any transfer
	// waiting for its answer.
	type Transfer = {
		allowed: boolean | null;
		pending_name: string | null;
		pending_email: string | null;
		given_to: string | null;
	};
	const transfer =
		!reissued && (view.status === "confirmed" || view.status === "cancelled")
			? ((
					await asVisitor(
						(tx) =>
							tx.$queryRaw<Transfer[]>`
							SELECT * FROM app.transfer_state(${claims.registrationId}::uuid, ${claims.eventId}::uuid)`,
					)
				)[0] ?? null)
			: null;
	// The files they sent with their answers (app.guest_uploads), to open
	// again from here.
	const files = await asVisitor(
		(tx) => tx.$queryRaw<
			{ id: string; name: string; type: string; bytes: number }[]
		>`
			SELECT id, name, type, bytes
			  FROM app.guest_uploads(${claims.registrationId}::uuid, ${claims.eventId}::uuid)`,
	);
	const transferPending =
		transfer?.pending_name && transfer.pending_email
			? { name: transfer.pending_name, email: transfer.pending_email }
			: null;
	const transferable =
		view.status === "confirmed" && Boolean(transfer?.allowed);

	const ends = endedAt(view.event);
	const ended = ends !== null && Date.now() > ends;
	const why = reissued
		? "This ticket was reissued. Use the newest email from the event."
		: view.status === "cancelled"
			? transfer?.given_to
				? `You transferred this ticket to ${transfer.given_to}. Their pass is the one that works now.`
				: "This ticket was cancelled."
			: view.status === "pending"
				? "Your application is with the host. We’ll email you when they decide."
				: view.status === "rejected"
					? `The host didn’t accept your application.${application?.reason ? ` Their reason: “${application.reason}”` : ""}${application?.resubmit && application.eventOpen ? " You can change your answers and apply again." : ""}`
					: accepted
						? offerLive
							? `You’re accepted. Your place is held until ${offerUntil(offer.offer_expires_at, view.event.timeZone)} while you pay for it.`
							: "You were accepted, but the time to pay ran out. Contact the host if you still want a place."
						: view.status !== "confirmed"
							? offerLive
								? `A place is yours if you want it. It’s held for you until ${offerUntil(offer.offer_expires_at, view.event.timeZone)}; after that it goes to the next person waiting.`
								: offer
									? "The place offered to you wasn’t claimed in time, so it went to the next person. You’re still on the waiting list."
									: "You’re on the waiting list. You’ll get an email if a place is offered to you."
							: ended
								? "This event has ended."
								: null;
	const live = why === null;

	// The answers the design prints, as words.
	const read = readForm(view.questions);
	const fields: FormField[] = read.ok ? read.fields : [];
	const answers: Record<string, string> = {};
	for (const field of fields) {
		const answer = view.answers[field.id];
		if (answer)
			answers[field.id] = answerText(
				field,
				answer.value as Parameters<typeof answerText>[1],
				answer.otherText,
			);
	}

	const event = {
		...view.event,
		startsAt: view.event.startsAt ? new Date(view.event.startsAt) : null,
	};
	const entry = live ? signPass(master, claims) : null;
	const design = designOf(view.design);
	const pass = renderPass({
		design,
		image: passImage(design),
		values: {
			...eventPassValues(event),
			ticket_name: view.ticketName,
			guest_name: view.attendeeName,
			ticket_code: live ? view.ticketCode : "",
			answers,
		},
		code: entry ? qrModules(entry) : null,
		retired: reissued
			? "Reissued"
			: view.status === "cancelled"
				? transfer?.given_to
					? "Transferred"
					: "Cancelled"
				: view.status === "pending"
					? "Awaiting\napproval"
					: view.status === "rejected"
						? "Not\naccepted"
						: accepted
							? "Accepted"
							: view.status !== "confirmed"
								? "Waiting\nlist"
								: "Event\nended",
		fonts: PAGE_PASS_FONTS,
		uid: "ticket",
		title: `${view.attendeeName}'s ${view.ticketName} ticket for ${view.event.title}`,
	});
	const where = whereText(event);
	const date = eventPassValues(event);

	// Applying again: the event's form, with what they sent in it.
	function againForm(app: NonNullable<typeof application>) {
		const read = readForm(app.questions ?? []);
		if (!read.ok || !claims) return null;
		const initialAnswers: Record<string, Answer> = {};
		const initialOther: Record<string, string> = {};
		for (const [id, a] of Object.entries(app.answers ?? {})) {
			initialAnswers[id] = a.value as Answer;
			if (a.otherText) initialOther[id] = a.otherText;
		}
		for (const f of read.fields) {
			if (f.core === "name") initialAnswers[f.id] = app.name;
			if (f.core === "email") initialAnswers[f.id] = app.email;
		}
		return (
			<ApplyAgain
				token={decodeURIComponent(token)}
				eventId={claims.eventId}
				files={files}
				fields={read.fields}
				ticketId={app.ticketId}
				email={app.email}
				initial={{ answers: initialAnswers, other: initialOther }}
			/>
		);
	}

	return (
		<Shell>
			<h1 className={styles.srOnly}>Your ticket for {view.event.title}</h1>
			<div className={styles.layout}>
				<section className={styles.stage} aria-label="Pass">
					<div
						className={styles.pass}
						data-retired={live ? undefined : true}
						// Drawn by renderPass: every word escaped, the artwork ours
						// (an own picture is only an address in our bucket).
						// biome-ignore lint/security/noDangerouslySetInnerHtml: see above
						dangerouslySetInnerHTML={{ __html: pass }}
					/>
				</section>

				<aside className={styles.side}>
					{why ? (
						<p className={styles.notice} role="status">
							{why}
						</p>
					) : null}

					{view.status === "rejected" &&
					application?.resubmit &&
					application.eventOpen &&
					!reissued &&
					!ended
						? againForm(application)
						: null}

					{offerLive && !reissued ? (
						<OfferClaim
							token={decodeURIComponent(token)}
							total={
								offer.price_minor > 0n
									? formatRupees(
											feeFor(offer.price_minor, offer.fee_paid_by).total,
										)
									: null
							}
						/>
					) : null}

					{live ? (
						<div className={styles.block}>
							<p className={styles.label} id="code-label">
								Ticket code
							</p>
							<CopyCode code={view.ticketCode} />
							{entry ? (
								<ShowCode
									svg={await qrSvg(entry)}
									code={view.ticketCode}
									name={view.attendeeName}
								/>
							) : null}
							<p className={styles.hint}>
								Show the code on your pass at the door. If it won’t scan, read
								out this code.
							</p>
						</div>
					) : null}

					<dl className={styles.facts}>
						<div>
							<dt>Event</dt>
							<dd>{view.event.title}</dd>
						</div>
						{view.event.partOf ? (
							<div>
								<dt>Part of</dt>
								<dd>{view.event.partOf}</dd>
							</div>
						) : null}
						<div>
							<dt>Ticket</dt>
							<dd>{view.ticketName}</dd>
						</div>
						{view.group ? (
							<div>
								<dt>Group</dt>
								<dd>{view.group}</dd>
							</div>
						) : null}
						<div>
							<dt>When</dt>
							<dd>
								{event.startsAt ? (
									<time dateTime={event.startsAt.toISOString()}>
										{date.event_date}, {date.event_time}
									</time>
								) : (
									"Date to be announced"
								)}
							</dd>
						</div>
						{where ? (
							<div>
								<dt>Where</dt>
								<dd>{where}</dd>
							</div>
						) : null}
						{files.length > 0 ? (
							<div>
								<dt>
									{files.length === 1 ? "File you sent" : "Files you sent"}
								</dt>
								<dd>
									<ul className={styles.files}>
										{files.map((file) => (
											<li key={file.id}>
												<a
													className={styles.file}
													href={`/t/${token}/file/${file.id}`}
													rel="noopener"
												>
													{file.name}
												</a>
											</li>
										))}
									</ul>
								</dd>
							</div>
						) : null}
					</dl>

					<p className={styles.hint}>
						{view.status === "pending" || view.status === "rejected" || accepted
							? "This page shows where your application stands. Don’t share its link."
							: "This page is your ticket. Don’t share its link."}
					</p>

					{transferable ? (
						<TransferSelf
							token={decodeURIComponent(token)}
							pending={transferPending}
						/>
					) : null}

					{cancellable ? (
						<CancelSelf
							token={decodeURIComponent(token)}
							waiting={view.status === "waitlisted"}
							applying={view.status === "pending" || view.status === "rejected"}
							accepted={accepted}
						/>
					) : null}
				</aside>
			</div>
		</Shell>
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
