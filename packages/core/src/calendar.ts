/**
 * Add to calendar: an event as a Google Calendar link, an Outlook.com link
 * and an iCalendar (.ics, RFC 5545) file for Apple Calendar and the rest.
 * Only what the public event page already shows goes in: never an online
 * event's join link, which is for ticket holders.
 */

export type CalendarEvent = {
	/** Stable across downloads, so a second import updates the first. */
	id: string;
	title: string;
	/** ISO instants. */
	startsAt: string;
	endsAt: string | null;
	/** The public event page. */
	url: string;
	/** Place name and address as the page shows them; null when online only or unset. */
	location: string | null;
	/** A line or two about the event. */
	summary: string;
};

/** No end set: one hour, as calendars assume. */
const DEFAULT_LENGTH_MS = 60 * 60 * 1000;

function span(event: CalendarEvent): { start: Date; end: Date } {
	const start = new Date(event.startsAt);
	const end = event.endsAt ? new Date(event.endsAt) : null;
	return {
		start,
		end:
			end && end.getTime() > start.getTime()
				? end
				: new Date(start.getTime() + DEFAULT_LENGTH_MS),
	};
}

/** 20270206T040000Z */
const stamp = (d: Date) =>
	d
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}/, "");

function details(event: CalendarEvent): string {
	return [event.summary.trim(), event.url].filter(Boolean).join("\n\n");
}

export function googleCalendarUrl(event: CalendarEvent): string {
	const { start, end } = span(event);
	const query = new URLSearchParams({
		action: "TEMPLATE",
		text: event.title,
		dates: `${stamp(start)}/${stamp(end)}`,
		details: details(event),
	});
	if (event.location) query.set("location", event.location);
	return `https://calendar.google.com/calendar/render?${query}`;
}

export function outlookCalendarUrl(event: CalendarEvent): string {
	const { start, end } = span(event);
	const query = new URLSearchParams({
		path: "/calendar/action/compose",
		rru: "addevent",
		subject: event.title,
		startdt: start.toISOString(),
		enddt: end.toISOString(),
		body: details(event),
	});
	if (event.location) query.set("location", event.location);
	return `https://outlook.live.com/calendar/0/action/compose?${query}`;
}

/** RFC 5545 3.3.11: backslash, semicolon, comma and line breaks escaped. */
const text = (value: string) =>
	value
		.replace(/\\/g, "\\\\")
		.replace(/;/g, "\\;")
		.replace(/,/g, "\\,")
		.replace(/\r\n|\r|\n/g, "\\n");

/** RFC 5545 3.1: lines of at most 75 octets, continued with a space. */
function fold(line: string): string {
	const bytes = new TextEncoder();
	const out: string[] = [];
	let current = "";
	let size = 0;
	for (const ch of line) {
		const n = bytes.encode(ch).length;
		const limit = out.length === 0 ? 75 : 74;
		if (size + n > limit) {
			out.push(current);
			current = "";
			size = 0;
		}
		current += ch;
		size += n;
	}
	out.push(current);
	return out.join("\r\n ");
}

/** The .ics file, CRLF line ends as the standard asks. */
export function icsFile(event: CalendarEvent, now: Date = new Date()): string {
	const { start, end } = span(event);
	const lines = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//MakeMyEvent//Event calendar//EN",
		"CALSCALE:GREGORIAN",
		"METHOD:PUBLISH",
		"BEGIN:VEVENT",
		`UID:${event.id}@makemyevent.org`,
		`DTSTAMP:${stamp(now)}`,
		`DTSTART:${stamp(start)}`,
		`DTEND:${stamp(end)}`,
		`SUMMARY:${text(event.title)}`,
		`DESCRIPTION:${text(details(event))}`,
		`URL:${event.url}`,
		...(event.location ? [`LOCATION:${text(event.location)}`] : []),
		"END:VEVENT",
		"END:VCALENDAR",
	];
	return `${lines.map(fold).join("\r\n")}\r\n`;
}

/** A file name from the title: "winter-build-hackathon.ics". */
export function icsFileName(title: string): string {
	const base = title
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60)
		.replace(/-+$/, "");
	return `${base || "event"}.ics`;
}
