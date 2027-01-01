"use client";

import { useActionState, useId, useState } from "react";
import dialog from "@/app/dashboard/create-event.module.css";
import { Popup } from "@/app/dashboard/popup";
import styles from "../settings.module.css";
import {
	type DangerResult,
	deleteOrganization,
	leaveOrganization,
	transferOrganization,
} from "./danger-actions";
import { Select } from "@/components/ui/select";

const count = new Intl.NumberFormat("en-US");

type Props = { orgId: string; handle: string; name: string };

/**
 * Hand on: the owner chooses one of the organization's joined admins and
 * types the slug. They stay on as an admin themselves.
 */
export function TransferOrganization({
	orgId,
	handle,
	name,
	admins,
}: Props & { admins: { id: string; label: string }[] }) {
	const [open, setOpen] = useState(false);
	return (
		<section className={styles.dangerCard} aria-labelledby="transfer-title">
			<div className={styles.dangerText}>
				<h3 className={styles.dangerTitle} id="transfer-title">
					Transfer ownership
				</h3>
				<p className={styles.dangerLead}>
					{admins.length > 0
						? "Make one of its admins the owner. You stay on as an admin."
						: "Only an admin who has joined can become the owner. Add one on Team members first."}
				</p>
			</div>
			{admins.length > 0 ? (
				<button
					type="button"
					className={styles.dangerButton}
					aria-haspopup="dialog"
					onClick={() => setOpen(true)}
				>
					Transfer
				</button>
			) : null}
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title="Transfer ownership?"
			>
				<ConfirmForm
					action={transferOrganization.bind(null, orgId, handle)}
					handle={handle}
					lead={`The new owner can delete ${name} or hand it on again. You become an admin, and can’t undo this yourself.`}
					submitLabel="Transfer ownership"
					pendingLabel="Transferring…"
					onCancel={() => setOpen(false)}
				>
					<AdminPicker admins={admins} />
				</ConfirmForm>
			</Popup>
		</section>
	);
}

function AdminPicker({ admins }: { admins: { id: string; label: string }[] }) {
	const id = useId();
	return (
		<div className={dialog.field}>
			<label className={dialog.label} htmlFor={id}>
				New owner
			</label>
			<Select
				id={id}
				name="memberId"
				className={dialog.input}
				defaultValue={admins[0]?.id}
			>
				{admins.map((admin) => (
					<option key={admin.id} value={admin.id}>
						{admin.label}
					</option>
				))}
			</Select>
		</div>
	);
}

/**
 * Delete: only while it hosts no events, since its events name it as their
 * host. Its page, profile, links and team go; the audit log keeps the record.
 */
export function DeleteOrganization({
	orgId,
	handle,
	name,
	events,
}: Props & { events: number }) {
	const [open, setOpen] = useState(false);
	const blocked = events > 0;
	return (
		<section className={styles.dangerCard} aria-labelledby="delete-title">
			<div className={styles.dangerText}>
				<h3 className={styles.dangerTitle} id="delete-title">
					Delete organization
				</h3>
				<p className={styles.dangerLead}>
					{blocked
						? `It hosts ${count.format(events)} ${events === 1 ? "event" : "events"}, so it can’t be deleted. Draft events can be deleted from the dashboard; published ones keep their host.`
						: `Its page at makemyevent.org/${handle}, its profile and its team go for good.`}
				</p>
			</div>
			{blocked ? null : (
				<button
					type="button"
					className={styles.dangerButton}
					aria-haspopup="dialog"
					onClick={() => setOpen(true)}
				>
					Delete
				</button>
			)}
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title="Delete this organization?"
			>
				<ConfirmForm
					action={deleteOrganization.bind(null, orgId, handle)}
					handle={handle}
					lead={`${name} is removed for everyone: its page, profile, links and team. Its slug becomes free for anyone. This can’t be undone.`}
					submitLabel="Delete organization"
					pendingLabel="Deleting…"
					onCancel={() => setOpen(false)}
				/>
			</Popup>
		</section>
	);
}

/** Leave: anyone on the team but the owner. */
export function LeaveOrganization({ orgId, handle, name }: Props) {
	const [open, setOpen] = useState(false);
	const [state, formAction, pending] = useActionState<DangerResult, FormData>(
		leaveOrganization.bind(null, orgId, handle),
		null,
	);
	return (
		<section className={styles.dangerCard} aria-labelledby="leave-title">
			<div className={styles.dangerText}>
				<h3 className={styles.dangerTitle} id="leave-title">
					Leave organization
				</h3>
				<p className={styles.dangerLead}>
					You lose your role here, and with it {name}'s events. An admin can add
					you again.
				</p>
			</div>
			<button
				type="button"
				className={styles.dangerButton}
				aria-haspopup="dialog"
				onClick={() => setOpen(true)}
			>
				Leave
			</button>
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title={`Leave ${name}?`}
			>
				<form
					data-confirm-access
					className={styles.dangerForm}
					action={formAction}
				>
					<p className={dialog.lead}>
						You lose access to its settings and its events straight away.
					</p>
					{state ? (
						<p className={styles.dangerError} role="alert">
							{state.message}
						</p>
					) : null}
					<div className={dialog.actions}>
						<button
							type="button"
							className={dialog.secondary}
							onClick={() => setOpen(false)}
							disabled={pending}
						>
							Stay
						</button>
						<button
							type="submit"
							className={`${dialog.secondary} ${dialog.discard}`}
							disabled={pending}
							aria-busy={pending || undefined}
						>
							{pending ? "Leaving…" : "Leave"}
						</button>
					</div>
				</form>
			</Popup>
		</section>
	);
}

/**
 * The confirm step of an act that can't be undone: what happens, anything
 * to choose, and the slug typed out before the button wakes.
 */
function ConfirmForm({
	action,
	handle,
	lead,
	submitLabel,
	pendingLabel,
	onCancel,
	children,
}: {
	action: (state: DangerResult, form: FormData) => Promise<DangerResult>;
	handle: string;
	lead: string;
	submitLabel: string;
	pendingLabel: string;
	onCancel: () => void;
	children?: React.ReactNode;
}) {
	const id = useId();
	const [typed, setTyped] = useState("");
	const [state, formAction, pending] = useActionState(action, null);
	const matches = typed.trim().toLowerCase() === handle;

	return (
		<form data-confirm-access className={styles.dangerForm} action={formAction}>
			<p className={dialog.lead}>{lead}</p>
			{children}
			<div className={dialog.field}>
				<label className={dialog.label} htmlFor={`${id}confirm`}>
					Type {handle} to confirm
				</label>
				<input
					id={`${id}confirm`}
					name="confirm"
					className={dialog.input}
					value={typed}
					onChange={(event) => setTyped(event.target.value)}
					placeholder={handle}
					autoComplete="off"
					autoCapitalize="none"
					spellCheck={false}
					disabled={pending}
				/>
			</div>
			{state ? (
				<p className={styles.dangerError} role="alert">
					{state.message}
				</p>
			) : null}
			<div className={dialog.actions}>
				<button
					type="button"
					className={dialog.secondary}
					onClick={onCancel}
					disabled={pending}
				>
					Cancel
				</button>
				<button
					type="submit"
					className={`${dialog.secondary} ${dialog.discard}`}
					disabled={!matches || pending}
					aria-busy={pending || undefined}
				>
					{pending ? pendingLabel : submitLabel}
				</button>
			</div>
		</form>
	);
}
