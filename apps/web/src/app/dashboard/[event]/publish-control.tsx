"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { ownClose, useModalDialog } from "@/components/ui/use-modal-dialog";
import { setPublished } from "./publish-actions";
import type { PublishNeed } from "./publish-check";
import styles from "./publish-control.module.css";

/**
 * At the end of the event header, for those who manage the event:
 *
 *   draft      [Preview ↗] [Publish]
 *   published  ● Live  [View page ↗] [Unpublish]
 *
 * Both changes ask first, in a dialog that says what will happen. Publish
 * lists what the event still needs, each linking to where it's fixed, and
 * can't be pressed until the list is empty.
 */
export function PublishControl({
	eventId,
	slug,
	published,
	needs,
	address,
}: {
	eventId: string;
	slug: string;
	published: boolean;
	needs: PublishNeed[];
	/** The page's address without https://, e.g. makemyevent.org/event/slug. */
	address: string;
}) {
	const id = useId();
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [serverNeeds, setServerNeeds] = useState<string[]>([]);
	const [pending, startTransition] = useTransition();
	const ref = useModalDialog(open);
	const href = `/event/${encodeURIComponent(slug)}`;
	const blocked = !published && needs.length > 0;

	function confirm() {
		setError(null);
		setServerNeeds([]);
		startTransition(async () => {
			const result = await setPublished(eventId, !published);
			if (!result.ok) {
				setError(result.message);
				setServerNeeds(result.needs ?? []);
				return;
			}
			setOpen(false);
			router.refresh();
		});
	}

	return (
		<div className={styles.control}>
			{published ? (
				<span className={styles.live}>
					<span className={styles.liveDot} aria-hidden="true" />
					Live
				</span>
			) : null}
			<Link
				className={styles.secondary}
				href={href}
				target="_blank"
				rel="noopener"
			>
				{published ? "View page" : "Preview"}
				<span className={styles.srOnly}> (opens in a new tab)</span>
				<span aria-hidden="true"> ↗</span>
			</Link>
			<button
				type="button"
				className={published ? styles.secondary : styles.primary}
				onClick={() => {
					setError(null);
					setServerNeeds([]);
					setOpen(true);
				}}
			>
				{published ? "Unpublish" : "Publish"}
			</button>

			<dialog
				ref={ref}
				className={styles.dialog}
				aria-labelledby={`${id}title`}
				aria-describedby={`${id}lead`}
				onClose={ownClose(() => setOpen(false))}
			>
				<div className={styles.body}>
					<h2 className={styles.title} id={`${id}title`}>
						{published ? "Unpublish this event?" : "Publish this event?"}
					</h2>
					<p className={styles.lead} id={`${id}lead`}>
						{published ? (
							<>
								Its page goes back to a draft only your team can see. Guests
								already registered keep their places.
							</>
						) : (
							<>
								Its page goes live at{" "}
								<span className={styles.address}>{address}</span>. Anyone with
								the link can see it and register.
							</>
						)}
					</p>

					{blocked ? (
						<div className={styles.needs}>
							<p className={styles.needsTitle}>Before it can go live:</p>
							<ul className={styles.needList}>
								{needs.map((need) => (
									<li key={need.key} className={styles.need}>
										<span>{need.text}</span>
										<Link
											className={styles.fix}
											href={`/dashboard/${encodeURIComponent(slug)}/${need.section}`}
											onClick={() => setOpen(false)}
										>
											{need.section === "edit" ? "Event page" : "Form builder"}
										</Link>
									</li>
								))}
							</ul>
						</div>
					) : null}

					{error ? (
						<div className={styles.error} role="alert">
							<p>{error}</p>
							{serverNeeds.length > 0 ? (
								<ul>
									{serverNeeds.map((text) => (
										<li key={text}>{text}</li>
									))}
								</ul>
							) : null}
						</div>
					) : null}
				</div>
				<div className={styles.actions}>
					<button
						type="button"
						className={styles.secondary}
						onClick={() => ref.current?.close()}
					>
						Cancel
					</button>
					<button
						type="button"
						className={published ? styles.danger : styles.primary}
						disabled={pending || blocked}
						aria-disabled={pending || blocked}
						onClick={confirm}
					>
						{pending
							? published
								? "Unpublishing…"
								: "Publishing…"
							: published
								? "Unpublish"
								: "Publish"}
					</button>
				</div>
			</dialog>
		</div>
	);
}
