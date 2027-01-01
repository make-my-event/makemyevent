import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	passHtml,
	passSubject,
	passText,
} from "@/app/dashboard/[event]/guests/pass-email";
import type { SendResult } from "./email";
import { whenText, whereText } from "./event-text";
import { env } from "./env";
import { signPass, signView } from "./pass-token";
import { qrPng } from "./qr";
import { limited } from "./rate-limit";
import { sendEventEmail } from "./event-email";

/**
 * One guest's pass, emailed: the same email whether the team sends it
 * (Guests → Send pass) or the guest just registered on the public page.
 * The QR inside holds a signed token, never an id; the button opens the
 * guest's ticket page by a signed link.
 *
 * The caller has checked the guest is confirmed, the minute between sends,
 * and the inbox's limit.
 */

/** One email per guest per minute, however often it is asked for. */
export const RESEND_GAP_MS = 60_000;

/** The symbol beside the name at the top of the email (next.config ships it). */
const LOGO_FILE = "makemyevent-symbol-164x180.png";
let logo: Promise<Buffer | null> | null = null;

/** Read once per server; an email goes out without it rather than not at all. */
function logoPng(): Promise<Buffer | null> {
	logo ??= readFile(join(process.cwd(), "public", LOGO_FILE)).catch(() => null);
	return logo;
}

/** "Sat, Nov 28", in the event's zone, for the subject line. */
function dayText(start: Date | null, timeZone: string | null): string | null {
	if (!start) return null;
	return new Intl.DateTimeFormat("en-US", {
		timeZone: timeZone ?? "UTC",
		weekday: "short",
		month: "short",
		day: "numeric",
	}).format(start);
}

export type PassMailEvent = {
	id: string;
	title: string;
	startsAt: Date | null;
	timeZone: string | null;
	format: string;
	venueName: string | null;
	venueAddress: string | null;
	ticketKeyVersion: number;
	/** A sub-event's main event, named under the title. */
	parent?: { title: string } | null;
};

/** What a pass email reads of its event, for a Prisma select. */
export const PASS_MAIL_EVENT = {
	title: true,
	startsAt: true,
	timeZone: true,
	format: true,
	venueName: true,
	venueAddress: true,
	ticketKeyVersion: true,
	parent: { select: { title: true } },
} as const;

export type PassMailGuest = {
	id: string;
	attendeeName: string;
	attendeeEmail: string;
	ticketCode: string;
	ticketName: string;
	/** One place of a group booking: which, of how many. */
	seat?: { number: number; of: number } | undefined;
};

/**
 * Every pass of a booking, one email each (so each can be forwarded to
 * whoever uses it). A group's passes all go to the buyer, numbered; a
 * team's each go to their own member, who is named on the place; each
 * member's inbox counts against what it may be sent (passes.recipient), and
 * one that has had too many is skipped. True when all of them went.
 */
export async function emailPasses(
	master: Buffer,
	event: PassMailEvent,
	guest: Omit<PassMailGuest, "id" | "ticketCode" | "seat">,
	/** Each place, with its own name and email when it has them (a team's). */
	places: {
		id: string;
		ticketCode: string;
		attendeeName?: string | null;
		attendeeEmail?: string | null;
	}[],
	now = Date.now(),
): Promise<{ ok: boolean; failed: string[] }> {
	const failed: string[] = [];
	const to = (place: (typeof places)[number]) =>
		place.attendeeEmail ?? guest.attendeeEmail;
	// All to one inbox: numbered, "2 of 3". A team's go one to each member.
	const numbered =
		places.length > 1 && places.every((p) => to(p) === guest.attendeeEmail);
	for (const [i, place] of places.entries()) {
		// The caller charged the buyer's inbox. Anyone else's (a team member's,
		// typed by whoever registered) is charged here, so one registration
		// can't send passes to many inboxes past what each may be sent.
		if (
			to(place) !== guest.attendeeEmail &&
			(await limited("passes.recipient", { email: to(place) }))
		) {
			failed.push(place.id);
			continue;
		}
		const sent = await emailPass(
			master,
			event,
			{
				...guest,
				attendeeName: place.attendeeName ?? guest.attendeeName,
				attendeeEmail: to(place),
				id: place.id,
				ticketCode: place.ticketCode,
				seat: numbered ? { number: i + 1, of: places.length } : undefined,
			},
			now,
		);
		if (!sent.ok) failed.push(place.id);
	}
	return { ok: failed.length === 0, failed };
}

export async function emailPass(
	master: Buffer,
	event: PassMailEvent,
	guest: PassMailGuest,
	now = Date.now(),
): Promise<SendResult> {
	const symbol = await logoPng();
	const signed = {
		eventId: event.id,
		registrationId: guest.id,
		version: event.ticketKeyVersion,
	};
	const png = await qrPng(signPass(master, signed), 320);
	const details = {
		guestName: guest.attendeeName,
		eventTitle: event.title,
		partOf: event.parent?.title ?? null,
		when: whenText(event.startsAt, event.timeZone),
		where: whereText(event),
		ticketName: guest.seat
			? `${guest.ticketName} · ${guest.seat.number} of ${guest.seat.of}`
			: guest.ticketName,
		ticketCode: guest.ticketCode,
		qrCid: "pass-qr",
		ticketUrl: `${env.appUrl}/t/${signView(master, signed)}`,
		ticketsUrl: `${env.appUrl}/dashboard/attending`,
		logoCid: symbol ? "logo" : null,
	};
	return sendEventEmail(event.id, {
		to: guest.attendeeEmail,
		subject: `${passSubject(event.title, dayText(event.startsAt, event.timeZone))}${
			guest.seat ? ` (${guest.seat.number} of ${guest.seat.of})` : ""
		}`,
		html: passHtml(details),
		text: passText(details),
		attachments: [
			{
				filename: `pass-${guest.ticketCode}.png`,
				content: png.toString("base64"),
				contentId: "pass-qr",
			},
			...(symbol
				? [
						{
							filename: "makemyevent.png",
							content: symbol.toString("base64"),
							contentId: "logo",
						},
					]
				: []),
		],
		// Within the minute, a retry of the same send is the same email.
		idempotencyKey: `pass:${guest.id}:${Math.floor(now / RESEND_GAP_MS)}`,
	});
}
