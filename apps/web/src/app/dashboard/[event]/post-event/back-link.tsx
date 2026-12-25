import Link from "next/link";
import { RightIcon } from "@/components/icons";
import styles from "./post-event.module.css";

/** Back to Post Event's overview, above each of its pages. */
export function PostEventBackLink({ slug }: { slug: string }) {
	return (
		<nav className={styles.crumbs} aria-label="Breadcrumb">
			<Link
				className={styles.crumb}
				href={`/dashboard/${encodeURIComponent(slug)}/post-event`}
			>
				<RightIcon className={styles.crumbIcon} />
				Post Event
			</Link>
		</nav>
	);
}

/** Its frame while a page loads. */
export function PostEventBackLinkSkeleton() {
	return (
		<div className={styles.crumbs} aria-hidden="true">
			<span className={`${styles.bone} ${styles.boneCrumb}`} />
		</div>
	);
}
