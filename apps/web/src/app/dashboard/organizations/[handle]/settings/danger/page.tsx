import type { Metadata } from "next";
import { asUser } from "@/lib/db";
import { orgSettings } from "../load-org";
import styles from "../settings.module.css";
import {
	DeleteOrganization,
	LeaveOrganization,
	TransferOrganization,
} from "./danger-zone";

type Props = { params: Promise<{ handle: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { org } = await orgSettings((await params).handle);
	return {
		title: `Danger zone · ${org.name}`,
		robots: { index: false, follow: false },
	};
}

/**
 * Danger zone. The owner hands the organization to a joined admin, or
 * deletes it while it hosts no events; anyone else on the team may leave.
 */
export default async function DangerSettingsPage({ params }: Props) {
	const { handle } = await params;
	const { user, org, role } = await orgSettings(handle);

	if (role !== "owner")
		return (
			<div className={styles.profile}>
				<h2 className={styles.sectionTitle}>Danger zone</h2>
				<LeaveOrganization orgId={org.id} handle={org.handle} name={org.name} />
			</div>
		);

	const { admins, events } = await asUser(user, async (tx) => ({
		admins: await tx.organizationMember.findMany({
			where: { organizationId: org.id, role: "admin", userId: { not: null } },
			select: { id: true, displayName: true, email: true },
			orderBy: { displayName: "asc" },
		}),
		events: await tx.event.count({ where: { organizationId: org.id } }),
	}));

	return (
		<div className={styles.profile}>
			<h2 className={styles.sectionTitle}>Danger zone</h2>
			<TransferOrganization
				orgId={org.id}
				handle={org.handle}
				name={org.name}
				admins={admins.map((admin) => ({
					id: admin.id,
					label: `${admin.displayName} (${admin.email})`,
				}))}
			/>
			<DeleteOrganization
				orgId={org.id}
				handle={org.handle}
				name={org.name}
				events={events}
			/>
		</div>
	);
}
