import shell from "../../event-shell.module.css";
import { PostEventBackLinkSkeleton } from "../back-link";
import { EmailEditorSkeleton } from "../email/email-editor-loader";
import page from "../email/email-page.module.css";

/** The sorry email page while it loads: the back link, the head, the editor. */
export default function SorryLoading() {
	return (
		<main aria-busy="true">
			<p className={shell.srOnly} role="status">
				Loading the sorry email
			</p>
			<PostEventBackLinkSkeleton />
			<span className={page.boneHead} aria-hidden="true" />
			<EmailEditorSkeleton />
		</main>
	);
}
