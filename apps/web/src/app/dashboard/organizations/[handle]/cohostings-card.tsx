"use client";

import { useConfirmAccess } from "@/components/confirm-access";

import { useState, useTransition } from "react";
import team from "@/app/dashboard/[event]/overview/team-card.module.css";
import dialog from "@/app/dashboard/create-event.module.css";
import { Popup } from "@/app/dashboard/popup";
import { CloseIcon, TickIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { acceptCohost, declineCohost, leaveCohost } from "./cohost-actions";
import styles from "./cohostings-card.module.css";

export type Cohosting = {
	id: string;
	/** Waiting for this organization's answer; false once accepted. */
	pending: boolean;
	title: string;
	slug: string;
	when: string | null;
	published: boolean;
	/** Who hosts the event: its organization, or the person. */
	host: string;
};

/**
 * Overview → Co-hosting. Requests first, each with Accept and Decline; then
 * the events this organization co-hosts, each with Stop co-hosting. The
 * owner and admins answer; the rest of the team sees the list.
 *
 *   Co-hosting [2]
 *   Hackathon 2027   by IEDC Bootcamp · 6 Feb 2027        [✓] [✕]
 *   Design Day       by µLearn · 12 Mar 2027        Co-host   [✕]
 */
export function CohostingsCard({
	handle,
	items,
	canAnswer,
}: {
	handle: string;
	items: Cohosting[];
	canAnswer: boolean;
}) {
	const waiting = items.filter((item) => item.pending).length;

	return (
		<section className={team.card} aria-labelledby="cohosting-title">
			<header className={team.header}>
				<div className={team.heading}>
					<h2 className={team.title} id="cohosting-title">
						Co-hosting
					</h2>
					<span className={team.count}>
						<span className={team.srOnly}>, </span>
						{items.length}
					</span>
				</div>
			</header>
			{waiting > 0 ? (
				<p className={styles.lead}>
					{waiting === 1
						? "An event wants to name this organization as a co-host."
						: `${waiting} events want to name this organization as a co-host.`}{" "}
					Accepting puts it under Hosted by and lists the event on its page. It
					gives no access to the event’s dashboard or money.
				</p>
			) : null}
			<ul className={team.list}>
				{items.map((item) => (
					<Row
						key={item.id}
						handle={handle}
						item={item}
						canAnswer={canAnswer}
					/>
				))}
			</ul>
		</section>
	);
}

function Row({
	handle,
	item,
	canAnswer,
}: {
	handle: string;
	item: Cohosting;
	canAnswer: boolean;
}) {
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();
	const guard = useConfirmAccess();
	const answer = (accept: boolean) =>
		startTransition(async () => {
			setError(null);
			const result = await guard(() =>
				(accept ? acceptCohost : declineCohost)(handle, item.id, item.slug),
			);
			if (result && !result.ok) setError(result.message);
		});

	return (
		<li className={team.row}>
			<div className={team.who}>
				<span className={team.name}>
					<span className={team.nameText} title={item.title}>
						{item.published ? (
							<a className={styles.title} href={`/event/${item.slug}`}>
								{item.title}
							</a>
						) : (
							item.title
						)}
					</span>
				</span>
				<span className={team.email}>
					by {item.host}
					{item.when ? `, ${item.when}` : ""}
				</span>
				{error ? (
					<span className={team.formError} role="alert">
						{error}
					</span>
				) : null}
			</div>
			<div className={team.actions}>
				{item.pending ? (
					canAnswer ? (
						<>
							<IconButton
								label={`Decline ${item.title}`}
								tip="Decline"
								danger
								disabled={pending}
								onClick={() => answer(false)}
							>
								<CloseIcon />
							</IconButton>
							<IconButton
								label={`Accept ${item.title}`}
								tip="Accept"
								tipAlign="end"
								disabled={pending}
								aria-busy={pending || undefined}
								onClick={() => answer(true)}
							>
								<TickIcon />
							</IconButton>
						</>
					) : (
						<span className={team.invited}>Waiting</span>
					)
				) : (
					<>
						<span className={team.roleText}>Co-host</span>
						{canAnswer ? <LeaveButton handle={handle} item={item} /> : null}
					</>
				)}
			</div>
		</li>
	);
}

/** Asks first: the organization leaves the event page at once. */
function LeaveButton({ handle, item }: { handle: string; item: Cohosting }) {
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();
	const guard = useConfirmAccess();

	return (
		<>
			<IconButton
				danger
				label={`Stop co-hosting ${item.title}`}
				tip="Stop co-hosting"
				tipAlign="end"
				aria-haspopup="dialog"
				onClick={() => {
					setError(null);
					setOpen(true);
				}}
			>
				<CloseIcon />
			</IconButton>
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title="Stop co-hosting?"
			>
				<p className={dialog.lead}>
					This organization is no longer named on {item.title}’s page, and the
					event leaves this organization’s page. The host can invite it again.
				</p>
				{error ? (
					<p className={team.formError} role="alert">
						{error}
					</p>
				) : null}
				<div className={dialog.actions}>
					<button
						type="button"
						className={dialog.secondary}
						onClick={() => setOpen(false)}
						disabled={pending}
					>
						Keep
					</button>
					<button
						type="button"
						className={`${dialog.secondary} ${dialog.discard}`}
						disabled={pending}
						aria-busy={pending || undefined}
						onClick={() =>
							startTransition(async () => {
								const result = await guard(() =>
									leaveCohost(handle, item.id, item.slug),
								);
								if (!result) return;
								if (result.ok) setOpen(false);
								else setError(result.message);
							})
						}
					>
						{pending ? "Leaving…" : "Stop co-hosting"}
					</button>
				</div>
			</Popup>
		</>
	);
}
