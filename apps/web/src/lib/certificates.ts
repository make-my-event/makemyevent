import "server-only";
import {
	CERT_FIELDS,
	type CertField,
	type CertificateDesign,
	type CertificateRules,
	type CertValues,
	certificateDesign,
	certificateRules,
	defaultCertificateRules,
} from "@makemyevent/core";
import type { Prisma } from "@makemyevent/db";

/** The columns a certificate's design is read from. */
export const CERT_DESIGN_SELECT = {
	imagePath: true,
	imageWidth: true,
	imageHeight: true,
	layers: true,
} as const;

/**
 * A stored row's design, as the editor holds it. A row that no longer reads
 * (it can't, past the database's checks, but a later schema might) opens as
 * nothing uploaded, rather than breaking the page.
 */
export function designOf(row: {
	imagePath: string | null;
	imageWidth: number | null;
	imageHeight: number | null;
	layers: Prisma.JsonValue;
}): CertificateDesign {
	const parsed = certificateDesign.safeParse({
		image:
			row.imagePath && row.imageWidth && row.imageHeight
				? {
						path: row.imagePath,
						width: row.imageWidth,
						height: row.imageHeight,
					}
				: null,
		layers: row.layers,
	});
	return parsed.success ? parsed.data : { image: null, layers: [] };
}

/** "Dec 20, 2026", or "Dec 20 – 21, 2026" for an event over several days. */
export function certificateDates(event: {
	startsAt: Date | null;
	endsAt: Date | null;
	timeZone: string | null;
}): string {
	if (!event.startsAt) return "";
	const format = new Intl.DateTimeFormat("en-US", {
		timeZone: event.timeZone ?? "UTC",
		month: "short",
		day: "numeric",
		year: "numeric",
	});
	return event.endsAt && event.endsAt > event.startsAt
		? format.formatRange(event.startsAt, event.endsAt)
		: format.format(event.startsAt);
}

/** The day a certificate is issued, as printed on it. */
export function issuedOn(at: Date, timeZone: string | null): string {
	return new Intl.DateTimeFormat("en-US", {
		timeZone: timeZone ?? "UTC",
		month: "short",
		day: "numeric",
		year: "numeric",
	}).format(at);
}

/** A row's rules; one that doesn't read falls back to the starting rule. */
export function rulesOf(row: {
	match: string;
	rules: unknown;
}): CertificateRules {
	const parsed = certificateRules.safeParse({
		match: row.match,
		rules: row.rules,
	});
	return parsed.success ? parsed.data : defaultCertificateRules();
}

/** Where the event was, as a certificate prints it. */
export function certificateVenue(event: {
	format: string;
	venueName: string | null;
	venueAddress: string | null;
}): string {
	if (event.format === "online") return "Online";
	return [event.venueName, event.venueAddress].filter(Boolean).join(", ");
}

export type CertificateEvent = {
	title: string;
	startsAt: Date | null;
	endsAt: Date | null;
	timeZone: string | null;
	format: string;
	venueName: string | null;
	venueAddress: string | null;
};

export type CertificateGuest = {
	name: string;
	teamName: string | null;
	ticketName: string;
	/** Each answer as printed, by question id. */
	answers: Record<string, string>;
};

/** Every word one certificate can print: what is kept with it at issue. */
export function certificateValues(input: {
	event: CertificateEvent;
	issuer: string;
	code: string;
	issuedAt: Date;
	guest: CertificateGuest;
}): CertValues {
	const { event, guest } = input;
	return {
		guest_name: guest.name.replace(/\s+/g, " ").trim(),
		team_name: guest.teamName?.trim() ?? "",
		ticket_name: guest.ticketName,
		event_title: event.title,
		event_dates: certificateDates(event),
		venue: certificateVenue(event),
		hosted_by: input.issuer,
		certificate_id: input.code,
		issued_on: issuedOn(input.issuedAt, event.timeZone),
		answers: guest.answers,
	};
}

/** A stored issue's printed words; a row that doesn't read prints blanks. */
export function printedOf(raw: unknown): CertValues {
	const blank = Object.fromEntries(CERT_FIELDS.map((f) => [f, ""])) as Record<
		CertField,
		string
	>;
	if (!raw || typeof raw !== "object") return { ...blank, answers: {} };
	const row = raw as Record<string, unknown>;
	const answers =
		row.answers && typeof row.answers === "object"
			? Object.fromEntries(
					Object.entries(row.answers as Record<string, unknown>).filter(
						(e): e is [string, string] => typeof e[1] === "string",
					),
				)
			: {};
	for (const f of CERT_FIELDS)
		if (typeof row[f] === "string") blank[f] = row[f] as string;
	return { ...blank, answers };
}

/** A stored issue's design, read as a certificate's own is. */
export function issuedDesign(raw: unknown): CertificateDesign {
	const parsed = certificateDesign.safeParse(raw);
	return parsed.success ? parsed.data : { image: null, layers: [] };
}
