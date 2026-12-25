import "server-only";
import type { CertificateRules, CertRule } from "@makemyevent/core";
import { Prisma, type Tx } from "@makemyevent/db";

/**
 * Who a certificate goes to: the event's confirmed guests who match all (or
 * any) of its rules. One SQL condition on `r` (registrations), so the count
 * and the list are each one query, whatever the rules; every lookup inside
 * it is by an index (check_ins_once, registration_answers' key,
 * ticket_type_days' key). Runs under the caller's role, so RLS still decides
 * which guests can be read at all.
 */

/** Kinds of question whose answers are options, so a rule can name them. */
export const CHOICE_KINDS = [
	"select",
	"radio",
	"checkboxes",
	"yes_no",
] as const;

const checkedIn = Prisma.sql`EXISTS (
	SELECT 1 FROM check_ins c
	WHERE c.registration_id = r.id AND c.event_id = r.event_id)`;

/**
 * Every day their ticket admits (every event day, when the ticket names
 * none) has a check-in. An event without days has one check-in in all.
 */
const everyDay = Prisma.sql`(${checkedIn} AND NOT EXISTS (
	SELECT 1 FROM event_days d
	WHERE d.event_id = r.event_id
		AND (
			NOT EXISTS (
				SELECT 1 FROM ticket_type_days td
				WHERE td.ticket_type_id = r.ticket_type_id)
			OR EXISTS (
				SELECT 1 FROM ticket_type_days td
				WHERE td.ticket_type_id = r.ticket_type_id
					AND td.event_day_id = d.id))
		AND NOT EXISTS (
			SELECT 1 FROM check_ins c
			WHERE c.registration_id = r.id AND c.event_day_id = d.id)))`;

function condition(rule: CertRule): Prisma.Sql {
	switch (rule.type) {
		case "check_in":
			return rule.mode === "any_day"
				? checkedIn
				: rule.mode === "every_day"
					? everyDay
					: Prisma.sql`NOT ${checkedIn}`;
		case "ticket":
			return Prisma.sql`r.ticket_type_id = ANY(${rule.ticketIds}::uuid[])`;
		case "team":
			return rule.mode === "on_team"
				? Prisma.sql`coalesce(btrim(r.team_name), '') <> ''`
				: Prisma.sql`coalesce(btrim(r.team_name), '') = ''`;
		case "picked":
			return Prisma.sql`r.id = ANY(${rule.registrationIds}::uuid[])`;
		case "answer": {
			// One option (select, radio, yes/no) or several (checkboxes).
			const any = Prisma.sql`EXISTS (
				SELECT 1 FROM registration_answers a
				WHERE a.registration_id = r.id
					AND a.field_id = ${rule.fieldId}::uuid
					AND (
						(jsonb_typeof(a.value) = 'string'
							AND a.value #>> '{}' = ANY(${rule.values}::text[]))
						OR (jsonb_typeof(a.value) = 'array'
							AND jsonb_exists_any(a.value, ${rule.values}::text[]))))`;
			// Not answering counts as none of them.
			return rule.op === "any_of" ? any : Prisma.sql`NOT ${any}`;
		}
	}
}

/** The whole test: confirmed, in this event, and the rules. */
export function audienceWhere(
	eventId: string,
	rules: CertificateRules,
): Prisma.Sql {
	const parts = rules.rules.map(condition);
	const matched =
		parts.length === 0
			? Prisma.sql`TRUE`
			: Prisma.sql`(${Prisma.join(parts, rules.match === "all" ? " AND " : " OR ")})`;
	return Prisma.sql`r.event_id = ${eventId}::uuid
		AND r.status = 'confirmed'
		AND ${matched}`;
}

export type AudienceGuest = { id: string; name: string; ticket: string };

/** How many get it, and the first of them by name, for the list beside it. */
export async function audience(
	tx: Tx,
	eventId: string,
	rules: CertificateRules,
	sample = 30,
): Promise<{ count: number; guests: AudienceGuest[] }> {
	const where = audienceWhere(eventId, rules);
	const [counted, guests] = await Promise.all([
		tx.$queryRaw<{ n: bigint }[]>`
			SELECT count(*) AS n FROM registrations r WHERE ${where}`,
		tx.$queryRaw<AudienceGuest[]>`
			SELECT r.id::text AS id, r.attendee_name AS name, t.name AS ticket
			FROM registrations r
			JOIN ticket_types t
				ON t.id = r.ticket_type_id AND t.event_id = r.event_id
			WHERE ${where}
			ORDER BY r.attendee_name, r.id
			LIMIT ${sample}`,
	]);
	return { count: Number(counted[0]?.n ?? 0), guests };
}

/** How many each set of rules picks, in one pass over the guest list. */
export async function audienceCounts(
	tx: Tx,
	eventId: string,
	sets: CertificateRules[],
): Promise<number[]> {
	if (sets.length === 0) return [];
	const columns = sets.map((rules, i) => {
		const parts = rules.rules.map(condition);
		const matched =
			parts.length === 0
				? Prisma.sql`TRUE`
				: Prisma.join(parts, rules.match === "all" ? " AND " : " OR ");
		return Prisma.sql`count(*) FILTER (WHERE ${matched}) AS ${Prisma.raw(`c${i}`)}`;
	});
	const [row] = await tx.$queryRaw<Record<string, bigint>[]>`
		SELECT ${Prisma.join(columns, ", ")}
		FROM registrations r
		WHERE r.event_id = ${eventId}::uuid AND r.status = 'confirmed'`;
	return sets.map((_, i) => Number(row?.[`c${i}`] ?? 0));
}
