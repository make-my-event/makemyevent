import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	passHtml,
	passSubject,
	passText,
} from "@/app/dashboard/[event]/guests/pass-email";
import { type SendResult, sendEmail } from "./email";
import { whenText, whereText } from "./event-text";
import { env } from "./env";
import { signPass, signView } from "./pass-token";
import { qrPng } from "./qr";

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
};

export type PassMailGuest = {
	id: string;
	attendeeName: string;
	attendeeEmail: string;
	ticketCode: string;
	ticketName: string;
};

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
		when: whenText(event.startsAt, event.timeZone),
		where: whereText(event),
		ticketName: guest.ticketName,
		ticketCode: guest.ticketCode,
		qrCid: "pass-qr",
		ticketUrl: `${env.appUrl}/t/${signView(master, signed)}`,
		ticketsUrl: `${env.appUrl}/dashboard/attending`,
		logoCid: symbol ? "logo" : null,
	};
	return sendEmail({
		to: guest.attendeeEmail,
		subject: passSubject(event.title, dayText(event.startsAt, event.timeZone)),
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
