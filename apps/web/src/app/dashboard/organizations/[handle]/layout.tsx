import Link from "next/link";
import { RightIcon } from "@/components/icons";
import { Suspense } from "react";
import { UnsavedChangesGuard } from "@/app/dashboard/[event]/unsaved-changes";
import { organizedHref } from "../../types";
import form from "../new/org.module.css";
import { orgSettings } from "./load-org";
import { SettingsNav } from "./settings-nav";
import styles from "./settings.module.css";

/**
 * An organization's home in the dashboard, at /dashboard/organizations/{handle}:
 * the organization's name and the way to its page, the sections beside
 * whichever one is open. Its team only; anyone else gets a 404.
 *
 * The menu draws at once, every section's name held in place, and the
 * section's skeleton (loading.tsx) shows while the organization and the
 * person's role are read; the name and the sections their role opens
 * stream in. Each section's page gates itself: a layout is not
 * rendered again on a move between its pages, so it cannot be what keeps
 * people out (as the event dashboard).
 *
 * The guard asks to save or discard before leaving a section with edits.
 */
export default async function SettingsLayout({
	children,
	params,
}: {
	children: React.ReactNode;
	params: Promise<{ handle: string }>;
}) {
	const { handle } = await params;

	return (
		<UnsavedChangesGuard>
			<main className={styles.main}>
				<Suspense fallback={<HeadSkeleton />}>
					<Head handle={handle} />
				</Suspense>
				<div className={styles.shell}>
					<Suspense fallback={<SettingsNav handle={handle} orgRole={null} />}>
						<Nav handle={handle} />
					</Suspense>
					<div className={styles.content}>{children}</div>
				</div>
			</main>
		</UnsavedChangesGuard>
	);
}

/** The organization's name, read once for the request with the page's own read. */
async function Head({ handle }: { handle: string }) {
	const { org } = await orgSettings(handle);
	return (
		<div className={styles.head}>
			<div className={styles.headStart}>
				{/* Back to this organization's events, the list the gear opened from. */}
				<Link
					className={styles.back}
					href={organizedHref("", null, org.handle)}
					title={`${org.name} events`}
				>
					<RightIcon className={styles.backIcon} />
					<span className={styles.srOnly}>{org.name} events</span>
				</Link>
				<div className={styles.headText}>
					<h1 className={styles.title}>{org.name}</h1>
					<p className={styles.lead}>makemyevent.org/{org.handle}</p>
				</div>
			</div>
			<Link
				className={`${styles.secondary} ${styles.viewPage}`}
				href={`/${org.handle}`}
			>
				View page
			</Link>
		</div>
	);
}

/** The sections this person's role opens, from the same read. */
async function Nav({ handle }: { handle: string }) {
	const { role } = await orgSettings(handle);
	return <SettingsNav handle={handle} orgRole={role} />;
}

/** Sized like the head, so nothing moves when the name arrives. */
function HeadSkeleton() {
	return (
		<div className={styles.head} aria-hidden="true">
			<div className={styles.headStart}>
				<span className={styles.back} />
				<div className={styles.headText}>
					<span className={form.boneTitle} />
					<span className={form.boneLead} />
				</div>
			</div>
		</div>
	);
}
