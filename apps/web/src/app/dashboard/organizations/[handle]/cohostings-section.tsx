import { managesTeam } from "@makemyevent/core";
import { asUser } from "@/lib/db";
import { type Cohosting, CohostingsCard } from "./cohostings-card";
import { orgSettings } from "./load-org";

/**
 * Co-hosting, on Overview under the team: events that
 * invited this organization to co-host, waiting for an answer, and the
 * events it co-hosts. Nothing shows while there are none.
 */
export async function CohostingsSection({ handle }: { handle: string }) {
	const { user, org, role } = await orgSettings(handle);
	const rows = await asUser(
		user,
		(tx) =>
			tx.$queryRaw<
				{
					id: string;
					status: string;
					event_title: string;
					event_slug: string;
					starts_at: Date | null;
					time_zone: string | null;
					published: boolean;
					host_name: string;
				}[]
			>`SELECT * FROM app.org_cohostings(${org.id}::uuid)`,
	);
	if (rows.length === 0) return null;

	const items: Cohosting[] = rows.map((row) => ({
		id: row.id,
		pending: row.status === "pending",
		title: row.event_title,
		slug: row.event_slug,
		when: row.starts_at
			? new Intl.DateTimeFormat("en-IN", {
					day: "numeric",
					month: "short",
					year: "numeric",
					timeZone: row.time_zone ?? "UTC",
				}).format(row.starts_at)
			: null,
		published: row.published,
		host: row.host_name,
	}));

	return (
		<CohostingsCard
			handle={handle}
			items={items}
			canAnswer={managesTeam(role)}
		/>
	);
}
