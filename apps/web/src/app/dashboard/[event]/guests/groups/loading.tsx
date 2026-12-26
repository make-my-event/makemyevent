import shell from "../../event-shell.module.css";
import styles from "./groups.module.css";

/** Groups while it loads: its heading and the setup card's frame. */
export default function GroupsLoading() {
	return (
		<main aria-busy="true">
			<p className={shell.srOnly} role="status">
				Loading groups
			</p>
			<div className={styles.page} aria-hidden="true">
				<header className={styles.head}>
					<span className={styles.back}>Guests</span>
					<h3 className={styles.title}>Groups</h3>
					<p className={styles.lead}>
						Split guests into groups, such as tables or teams. Each guest goes
						into the group with the fewest people.
					</p>
				</header>
				<section className={`${styles.card} ${styles.skeleton}`} />
			</div>
		</main>
	);
}
