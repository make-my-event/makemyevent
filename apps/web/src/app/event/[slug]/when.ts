/**
 * When an event is, in its own time zone, as the ticket card's date cell
 * says it:
 *
 *   one day        day "Mon, 30 Nov"        time "7:00 – 8:00 am"
 *   more than one  day "30 Nov – 2 Dec"     time "7:00 am – 8:00 pm"
 *
 * The year is added when it isn't this year. The zone ("GMT+5:30") is
 * returned apart, to be set smaller.
 */
export function eventWhen(
	startsAt: string,
	endsAt: string | null,
	timeZone: string | null,
	now: Date,
): { day: string; time: string; zone: string; month: string; date: string } {
	const zone = timeZone ?? "UTC";
	const start = new Date(startsAt);
	const end = endsAt ? new Date(endsAt) : null;
	const year = (at: Date) =>
		new Intl.DateTimeFormat("en-GB", {
			timeZone: zone,
			year: "numeric",
		}).format(at);
	const withYear =
		year(start) !== year(now) ? { year: "numeric" as const } : {};
	// Built from its parts: the locale data puts a comma after the weekday
	// with a year and not without one.
	const bits = (at: Date) =>
		Object.fromEntries(
			new Intl.DateTimeFormat("en-GB", {
				timeZone: zone,
				weekday: "short",
				day: "numeric",
				month: "short",
				year: "numeric",
			})
				.formatToParts(at)
				.map((p) => [p.type, p.value]),
		) as Record<string, string>;
	const shortDay = (at: Date) => {
		const b = bits(at);
		return `${b.day} ${b.month}${"year" in withYear ? ` ${b.year}` : ""}`;
	};
	const dayOf = (at: Date) => `${bits(at).weekday}, ${shortDay(at)}`;
	// "7:00 am": hour and minutes, the day half in lower case.
	const clock = (at: Date) =>
		new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			hour: "numeric",
			minute: "2-digit",
		})
			.format(at)
			.replace(/\s?(AM|PM)$/, (_, half: string) => ` ${half.toLowerCase()}`);
	const hours = (at: Date) => clock(at).replace(/ (am|pm)$/, "");
	const half = (at: Date) => clock(at).slice(-2);

	const zoneText = zoneShort(start, zone);
	// The calendar tile beside the date on a phone: "FEB" over "20".
	const startBits = bits(start);
	const tile = {
		month: (startBits.month ?? "").toUpperCase(),
		date: startBits.day ?? "",
	};
	if (!end)
		return { day: dayOf(start), time: clock(start), zone: zoneText, ...tile };
	if (dayOf(start) === dayOf(end))
		return {
			day: dayOf(start),
			// "7:00 – 8:00 am", or "11:00 am – 1:00 pm" across noon.
			time:
				half(start) === half(end)
					? `${hours(start)} – ${clock(end)}`
					: `${clock(start)} – ${clock(end)}`,
			zone: zoneText,
			...tile,
		};
	return {
		day: `${shortDay(start)} – ${shortDay(end)}`,
		time: `${clock(start)} – ${clock(end)}`,
		zone: zoneText,
		...tile,
	};
}

/** "GMT+5:30", or the zone's short name ("PST") where it has one. */
function zoneShort(at: Date, zone: string): string {
	try {
		return (
			new Intl.DateTimeFormat("en-US", {
				timeZone: zone,
				timeZoneName: "short",
			})
				.formatToParts(at)
				.find((part) => part.type === "timeZoneName")?.value ?? ""
		);
	} catch {
		return "";
	}
}

/** "2 Dec, 10:00 am", for when registration opens. */
export function shortWhen(at: string, timeZone: string | null): string {
	const date = new Date(at);
	const zone = timeZone ?? "UTC";
	const day = new Intl.DateTimeFormat("en-GB", {
		timeZone: zone,
		day: "numeric",
		month: "short",
	}).format(date);
	const time = new Intl.DateTimeFormat("en-US", {
		timeZone: zone,
		hour: "numeric",
		minute: "2-digit",
	})
		.format(date)
		.replace(/\s?(AM|PM)$/, (_, half: string) => ` ${half.toLowerCase()}`);
	return `${day}, ${time}`;
}

/**
 * When an event starts, as a directory card says it, in the event's own
 * time zone: "Today, 3:30 pm", "Tomorrow, 6:00 pm", "Sat 6 Feb, 9:30 am"
 * (the year added when it isn't this year). An event that began on an
 * earlier day and hasn't ended says how long it runs: "On now, until 30 Dec".
 */
export function cardWhen(
	startsAt: string,
	endsAt: string | null,
	timeZone: string | null,
	now: Date,
): string {
	const zone = timeZone ?? "UTC";
	const start = new Date(startsAt);
	const end = endsAt ? new Date(endsAt) : null;
	const parts = (at: Date) =>
		Object.fromEntries(
			new Intl.DateTimeFormat("en-GB", {
				timeZone: zone,
				weekday: "short",
				day: "numeric",
				month: "short",
				year: "numeric",
			})
				.formatToParts(at)
				.map((p) => [p.type, p.value]),
		) as Record<string, string>;
	const key = (at: Date) => {
		const p = parts(at);
		return `${p.year}-${p.month}-${p.day}`;
	};
	const dateOf = (at: Date) => {
		const p = parts(at);
		return `${p.day} ${p.month}${p.year !== parts(now).year ? ` ${p.year}` : ""}`;
	};
	const today = key(now);
	if (end && start <= now && end > now && key(start) !== today)
		return `On now, until ${dateOf(end)}`;
	const time = new Intl.DateTimeFormat("en-US", {
		timeZone: zone,
		hour: "numeric",
		minute: "2-digit",
	})
		.format(start)
		.replace(/\s?(AM|PM)$/, (_, half: string) => ` ${half.toLowerCase()}`);
	const day =
		key(start) === today
			? "Today"
			: key(start) === key(new Date(now.getTime() + 86_400_000))
				? "Tomorrow"
				: `${parts(start).weekday} ${dateOf(start)}`;
	return `${day}, ${time}`;
}
