import { ORG_CAP } from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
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
 * Someone who already owns ORG_CAP sees why there is no form, and how to
 * ask for more (the database refuses a sixth either way).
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
			{parents.length >= ORG_CAP ? (
				<div className={styles.layout}>
					<section
						className={`${styles.card} ${styles.done}`}
						aria-labelledby="cap-title"
					>
						<h2 className={styles.doneTitle} id="cap-title">
							You own {ORG_CAP} organizations
						</h2>
						<p className={styles.doneBody}>
							That’s the most one person can create. Need more? Contact us and
							tell us about the clubs or communities you run. You can also hand
							one on to an admin from its Danger zone.
						</p>
						<div className={styles.capActions}>
							<Link className={styles.secondary} href="/dashboard">
								Back to dashboard
							</Link>
							<Link className={styles.primary} href="/contact">
								Contact us
							</Link>
						</div>
					</section>
				</div>
			) : (
				<CreateOrgForm parents={parents} />
			)}
		</main>
	);
}
