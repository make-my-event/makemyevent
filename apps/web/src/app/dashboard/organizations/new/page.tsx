import type { Metadata } from "next";
import { asUser } from "@/lib/db";
import { requireUser } from "@/lib/require-user";
import { CreateOrgForm } from "./create-org-form";
import styles from "./org.module.css";

export const metadata: Metadata = {
	title: "Create an organization",
	robots: { index: false, follow: false },
};

/**
 * Create an Organization: a club, community, institution or company that
 * hosts events under its own name, with a public page at
 * makemyevent.org/{handle}. Only the name is needed; the address fills in
 * from it, and everything else is optional.
 *
 * The parent list is the organizations this person owns: no one can file
 * their club under one they don't run (the database holds the same rule).
 */
export default async function NewOrganizationPage() {
	const user = await requireUser("/dashboard/organizations/new", "self");
	const parents = await asUser(user, (tx) =>
		tx.organization.findMany({
			where: { ownerUserId: user.id },
			select: { id: true, name: true },
			orderBy: { name: "asc" },
		}),
	);

	return (
		<main className={styles.main}>
			<div className={styles.head}>
				<h1 className={styles.title}>Create an organization</h1>
				<p className={styles.lead}>
					A public page for your club, community, institution or company, to
					host events under its name.
				</p>
			</div>
			<CreateOrgForm parents={parents} />
		</main>
	);
}
