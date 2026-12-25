import shell from "../../event-shell.module.css";
import { PostEventBackLinkSkeleton } from "../back-link";
import page from "../email/email-page.module.css";
import look from "./feedback.module.css";

/** The Feedback page while it loads: the head, the totals, the comments. */
export default function FeedbackLoading() {
	return (
		<main aria-busy="true">
			<p className={shell.srOnly} role="status">
				Loading feedback
			</p>
			<PostEventBackLinkSkeleton />
			<span className={page.boneHead} aria-hidden="true" />
			<span className={look.boneSummary} aria-hidden="true" />
			<span className={look.boneComments} aria-hidden="true" />
		</main>
	);
}
