import {
	bookingOf,
	canShowTicketsBy,
	readForm,
	SAMPLE_GUEST,
	utcToZoned,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import type { Metadata } from "next";
import { asUser } from "@/lib/db";
import { env } from "@/lib/env";
import { inviteToken, inviteUrl } from "@/lib/invite-token";
import { masterKey } from "@/lib/pass-token";
import {
	DESIGN_SELECT,
	designOf,
	eventPassValues,
	mediaBase,
} from "@/lib/pass";
import styles from "../event-shell.module.css";
import { loadManagedEvent } from "../load-event";
import { inviteMailOf } from "@/lib/invite-mail";
import { type CouponRow, CouponsPanel } from "./coupons-panel";
import type { InviteRow } from "./invites-panel";
import {
	type TicketQuestion,
	type TicketRow,
	TicketsView,
} from "./tickets-view";

export const metadata: Metadata = {
	title: "Tickets",
	robots: { index: false, follow: false },
};

type Props = { params: Promise<{ event: string }> };

const ISO_DAY = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Tickets: how many places there are and how they are used, then each
 * ticket and its rules. Every count is a read of a kept number or one
 * indexed count, never a scan of the guest list.
 */
export default async function TicketsPage({ params }: Props) {
	const { event: slug } = await params;
	const event = await loadManagedEvent(slug, "tickets");

	// The event's discount codes, the places each holds now and whether any
	// order used it: one query, beside the rest, on its own connection.
	const codes = asUser(
		event.viewer,
		(tx) => tx.$queryRaw<
			{
				id: string;
				code: string;
				kind: string;
				value: bigint;
				all_tickets: boolean;
				max_uses: number | null;
				starts_at: Date | null;
				ends_at: Date | null;
				active: boolean;
				uses: number;
				used: boolean;
				ticket_ids: string[];
			}[]
		>`
			SELECT c.id::text, c.code, c.kind, c.value, c.all_tickets, c.max_uses,
			       c.starts_at, c.ends_at, c.active,
			       app.coupon_uses(c.id)::int AS uses,
			       EXISTS (SELECT 1 FROM orders o WHERE o.coupon_id = c.id) AS used,
			       coalesce(array_agg(ct.ticket_type_id::text)
			                FILTER (WHERE ct.ticket_type_id IS NOT NULL), '{}') AS ticket_ids
			  FROM coupons c
			  LEFT JOIN coupon_tickets ct ON ct.coupon_id = c.id
			 WHERE c.event_id = ${event.id}::uuid
			 GROUP BY c.id
			 ORDER BY c.created_at`,
	);
	// Read below, after the rest: a failure surfaces there, not as unhandled.
	codes.catch(() => undefined);
	const data = await asUser(event.viewer, async (tx) => {
		const full = await tx.event.findUniqueOrThrow({
			where: { id: event.id },
			select: {
				capacity: true,
				format: true,
				venueName: true,
				venueAddress: true,
				days: { select: { id: true, day: true }, orderBy: { day: "asc" } },
				// The questions a ticket can be shown by (on the form, a choice
				// asked of everyone), read whole so the core reads them.
				formFields: {
					where: { archivedAt: null },
					orderBy: { position: "asc" },
				},
				ticketTypes: {
					orderBy: [{ position: "asc" }, { createdAt: "asc" }],
					select: {
						id: true,
						name: true,
						description: true,
						capacity: true,
						booking: true,
						maxPerPerson: true,
						teamMin: true,
						teamMax: true,
						inviteOnly: true,
						waitlistEnabled: true,
						waitlistAfter: true,
						waitlistAuto: true,
						offerHours: true,
						needsApproval: true,
						closedAt: true,
						multiDay: true,
						transferable: true,
						registeredCount: true,
						priceMinor: true,
						feePaidBy: true,
						availableFrom: true,
						availableUntil: true,
						hideUnavailable: true,
						label: true,
						labelTone: true,
						category: true,
						regularPriceMinor: true,
						showAfterTicketId: true,
						showIfFieldId: true,
						showIfOp: true,
						showIfValues: true,
						days: { select: { eventDay: { select: { day: true } } } },
						designs: { select: DESIGN_SELECT },
					},
				},
			},
		});
		// Today's door: on a day of a multi-day event, that day's; otherwise
		// everyone let in.
		const today = utcToZoned(new Date(), event.timeZone ?? "UTC").date;
		const day = full.days.find((d) => ISO_DAY(d.day) === today);
		const checkedIn = await tx.checkIn.count({
			where: { eventId: event.id, ...(day ? { eventDayId: day.id } : {}) },
		});
		const waiting = await tx.registration.groupBy({
			by: ["ticketTypeId"],
			where: { eventId: event.id, status: "waitlisted" },
			_count: { _all: true },
		});
		// Whether a paid ticket can be sold: the payment gateway needs a
		// mobile number, from a required phone question every guest sees.
		const phone = await tx.$queryRaw<{ id: string | null }[]>`
			SELECT app.checkout_phone_field(${event.id}::uuid)::text AS id`;
		// Without one, a phone question that is only optional, to make
		// required in one click rather than add a second.
		const optionalPhone = phone[0]?.id
			? null
			: await tx.formField.findFirst({
					where: {
						eventId: event.id,
						kind: "phone",
						archivedAt: null,
						// Shown to every guest: no conditions (see checkout_phone_field).
						OR: [
							{ showIf: { equals: Prisma.DbNull } },
							{ showIf: { equals: Prisma.JsonNull } },
						],
					},
					orderBy: { position: "asc" },
					select: { id: true, label: true },
				});
		// Each ticket's invites that still work, and the bookings each holds.
		const invites = await tx.ticketInvite.findMany({
			where: { eventId: event.id, revokedAt: null },
			orderBy: { createdAt: "asc" },
			select: {
				id: true,
				ticketTypeId: true,
				kind: true,
				label: true,
				email: true,
				code: true,
				maxUses: true,
				expiresAt: true,
			},
		});
		const used = await tx.$queryRaw<{ invite_id: string; uses: bigint }[]>`
			SELECT invite_id::text, count(DISTINCT coalesce(booking_id, id)) AS uses
			  FROM registrations
			 WHERE event_id = ${event.id}::uuid AND invite_id IS NOT NULL
			   AND status <> 'cancelled'
			 GROUP BY invite_id`;
		return {
			invites,
			used,
			optionalPhone,
			full,
			checkedIn,
			today: Boolean(day),
			waiting,
			phoneReady: Boolean(phone[0]?.id),
		};
	});

	const now = new Date();
	// A ticket's dates as the form shows them: on the event's own clock.
	const zone = event.timeZone;
	const wall = (at: Date | null) => {
		if (!at || !zone) return "";
		const moment = utcToZoned(at, zone);
		return `${moment.date}T${moment.time}`;
	};
	const waiting = new Map(
		data.waiting.map((row) => [row.ticketTypeId, row._count._all]),
	);
	const master = masterKey();
	const uses = new Map(data.used.map((u) => [u.invite_id, Number(u.uses)]));
	const invitesOf = (ticketId: string): InviteRow[] =>
		data.invites
			.filter((i) => i.ticketTypeId === ticketId)
			.map((i) => ({
				id: i.id,
				kind: i.kind === "email" || i.kind === "code" ? i.kind : "link",
				label: i.label,
				email: i.email,
				code: i.code,
				link:
					i.kind !== "code" && master
						? inviteUrl(env.appUrl, event.slug, inviteToken(master, i.id))
						: null,
				uses: uses.get(i.id) ?? 0,
				maxUses: i.kind === "email" ? 1 : i.maxUses,
				expires: i.expiresAt ? wall(i.expiresAt) : "",
				ended: i.expiresAt !== null && i.expiresAt <= now,
			}));
	const tickets: TicketRow[] = data.full.ticketTypes.map((t) => ({
		id: t.id,
		name: t.name,
		description: t.description,
		capacity: t.capacity === null ? null : Number(t.capacity),
		booking: bookingOf(t.booking),
		maxPerPerson: t.maxPerPerson,
		teamMin: t.teamMin,
		teamMax: t.teamMax,
		inviteOnly: t.inviteOnly,
		waitlist: t.waitlistEnabled,
		waitlistAfter: t.waitlistAfter,
		waitlistAuto: t.waitlistAuto,
		offerHours: t.offerHours,
		needsApproval: t.needsApproval,
		closed: t.closedAt !== null,
		multiDay: t.multiDay,
		transferable: t.transferable,
		registered: Number(t.registeredCount),
		waiting: waiting.get(t.id) ?? 0,
		days: t.days.map((d) => ISO_DAY(d.eventDay.day)).sort(),
		priceMinor: t.priceMinor.toString(),
		feeOnGuest: t.feePaidBy === "guest",
		availableFrom: wall(t.availableFrom),
		availableUntil: wall(t.availableUntil),
		hideUnavailable: t.hideUnavailable,
		invites: invitesOf(t.id),
		availability:
			t.availableFrom && t.availableFrom > now
				? "before"
				: t.availableUntil && t.availableUntil <= now
					? "after"
					: null,
		design: designOf(t.designs[0]),
		label: t.label ?? "",
		labelTone: t.labelTone,
		category: t.category ?? "",
		regularPriceMinor: t.regularPriceMinor?.toString() ?? null,
		showAfterTicketId: t.showAfterTicketId,
		showIf:
			t.showIfFieldId && (t.showIfOp === "any_of" || t.showIfOp === "none_of")
				? { fieldId: t.showIfFieldId, op: t.showIfOp, values: t.showIfValues }
				: null,
		link: `${env.appUrl}/event/${encodeURIComponent(event.slug)}?ticket=${t.id}`,
	}));
	const form = readForm(data.full.formFields);
	const questions: TicketQuestion[] = (form.ok ? form.fields : [])
		.filter(canShowTicketsBy)
		.map((f) => ({
			id: f.id,
			label: f.label,
			answers:
				f.kind === "yes_no"
					? [
							{ id: "yes", label: "Yes" },
							{ id: "no", label: "No" },
						]
					: (f.settings.options ?? []).map((o) => ({
							id: o.id,
							label: o.label,
						})),
		}));

	const couponRows: CouponRow[] = (await codes).map((c) => ({
		id: c.id,
		code: c.code,
		kind: c.kind === "amount" ? "amount" : "percent",
		value: c.value.toString(),
		allTickets: c.all_tickets,
		ticketIds: c.ticket_ids,
		maxUses: c.max_uses,
		uses: c.uses,
		used: c.used,
		startsAt: wall(c.starts_at),
		endsAt: wall(c.ends_at),
		active: c.active,
		timing:
			c.starts_at && c.starts_at > now
				? "early"
				: c.ends_at && c.ends_at <= now
					? "ended"
					: null,
		link: `${env.appUrl}/event/${encodeURIComponent(event.slug)}?code=${encodeURIComponent(c.code)}`,
	}));
	const paidTickets = data.full.ticketTypes
		.filter((t) => t.priceMinor > 0n)
		.map((t) => ({
			id: t.id,
			name: t.name,
			priceMinor: t.priceMinor.toString(),
		}));

	// The weekly invite email limit, for the "Invite by email" form. Only
	// those who manage the event read it; anyone else sees no line.
	const inviteMail = await asUser(event.viewer, (tx) =>
		inviteMailOf(tx, event.id),
	).catch(() => null);

	return (
		<main>
			<h2 className={styles.srOnly}>Tickets</h2>
			<TicketsView
				eventId={event.id}
				eventCapacity={
					data.full.capacity === null ? null : Number(data.full.capacity)
				}
				eventDays={data.full.days.map((d) => ISO_DAY(d.day))}
				timeZone={event.timeZone}
				checkedIn={data.checkedIn}
				checkedInToday={data.today}
				capacityHref={`/dashboard/${encodeURIComponent(event.slug)}/edit#capacity`}
				payments={{
					phoneReady: data.phoneReady,
					optionalPhone: data.optionalPhone,
					formHref: `/dashboard/${encodeURIComponent(event.slug)}/form-builder`,
				}}
				pass={{
					values: {
						...eventPassValues({ ...event, ...data.full }),
						...SAMPLE_GUEST,
					},
					designHref: `/dashboard/${encodeURIComponent(event.slug)}/tickets`,
					mediaBase: mediaBase(),
				}}
				tickets={tickets}
				questions={questions}
				inviteMail={inviteMail}
				coupons={
					<CouponsPanel
						eventId={event.id}
						tickets={paidTickets}
						coupons={couponRows}
					/>
				}
			/>
		</main>
	);
}
