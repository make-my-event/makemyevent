"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import {
	createAccessCode,
	createInviteLink,
	type InviteResult,
	inviteByEmail,
	turnOffInvite,
} from "./invite-actions";
import { allowanceText, type InviteMail } from "@/lib/invite-mail";
import styles from "./tickets.module.css";
import { CopyIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { copyText } from "@/components/ui/use-copy";

/** One way into an invite-only ticket, as the Tickets section lists it. */
export type InviteRow = {
	id: string;
	kind: "link" | "code" | "email";
	label: string | null;
	email: string | null;
	code: string | null;
	/** The share link to copy; null for a code, or without a signing key. */
	link: string | null;
	/** Bookings it holds now. */
	uses: number;
	/** The most it may hold; null for no limit. An email invitation: 1. */
	maxUses: number | null;
	/** Its end, as datetime-local on the event's clock; "" for none. */
	expires: string;
	/** Past its end. */
	ended: boolean;
};

type Adding = "link" | "code" | "email" | null;

/** "12 Dec, 10:00" from "2026-12-12T10:00", as written: no zone maths. */
function endText(local: string): string {
	const [date = "", time = ""] = local.split("T");
	const [y, m, d] = date.split("-").map(Number);
	const day = new Intl.DateTimeFormat("en-GB", {
		day: "numeric",
		month: "short",
		timeZone: "UTC",
	}).format(new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, d ?? 1)));
	return `${day}, ${time}`;
}

function usesText(invite: InviteRow): string {
	if (invite.kind === "email")
		return invite.uses > 0 ? "Registered" : "Not used yet";
	return invite.maxUses === null
		? `${invite.uses} used`
		: `${invite.uses} of ${invite.maxUses} used`;
}

const KIND_LABEL = {
	link: "Share link",
	code: "Access code",
	email: "Email",
} as const;

/**
 * Under "Invite only": who can get this ticket, and how. Tito's offers and
 * Luma's unlock codes, in one list.
 *
 *   Share link · Speakers        2 of 10 used · Ends 12 Dec   [Copy] [Turn off]
 *   Access code · K7QM2PXA       0 used                       [Copy] [Turn off]
 *   Email · asha@example.com     Not used yet                 [Copy] [Turn off]
 *   [New share link] [New access code] [Invite by email]
 */
export function InvitesPanel({
	eventId,
	ticketId,
	invites,
	inviteMail,
}: {
	eventId: string;
	ticketId: string;
	invites: InviteRow[];
	/** The weekly invite email limit; null when it couldn't be read. */
	inviteMail: InviteMail | null;
}) {
	const id = useId();
	const router = useRouter();
	const [adding, setAdding] = useState<Adding>(null);
	const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string }>({
		tone: "ok",
		text: "",
	});
	const [pending, start] = useTransition();

	function after(result: InviteResult, done?: () => void) {
		if (result.ok) {
			setStatus({ tone: "ok", text: result.message ?? "Saved." });
			done?.();
			router.refresh();
		} else setStatus({ tone: "error", text: result.message });
	}

	async function copy(text: string, what: string) {
		setStatus(
			(await copyText(text))
				? { tone: "ok", text: `${what} copied.` }
				: {
						tone: "error",
						text: "Couldn’t copy. Select it and copy it yourself.",
					},
		);
	}

	return (
		<div className={styles.invites}>
			<p className={styles.label} id={`${id}h`}>
				Invites
			</p>
			{invites.length === 0 ? (
				<p className={styles.hint}>
					No invites yet. Make a share link or an access code, or invite people
					by email.
				</p>
			) : (
				<ul className={styles.inviteList} aria-labelledby={`${id}h`}>
					{invites.map((invite) => {
						const name =
							invite.kind === "email"
								? invite.email
								: invite.kind === "code"
									? invite.code
									: invite.label;
						const copyText = invite.kind === "code" ? invite.code : invite.link;
						const what = invite.kind === "code" ? "Code" : "Link";
						return (
							<li key={invite.id} className={styles.invite}>
								<div className={styles.inviteMain}>
									<p className={styles.inviteName}>
										<span className={styles.inviteKind}>
											{KIND_LABEL[invite.kind]}
										</span>
										{name ? (
											<span
												className={
													invite.kind === "code" ? styles.inviteCode : undefined
												}
											>
												{name}
											</span>
										) : null}
									</p>
									<p className={styles.inviteMeta}>
										{usesText(invite)}
										{invite.expires
											? invite.ended
												? " · Ended"
												: ` · Ends ${endText(invite.expires)}`
											: ""}
									</p>
								</div>
								<div className={styles.inviteActions}>
									{copyText ? (
										<IconButton
											label={`Copy ${what.toLowerCase()}${name ? ` for ${name}` : ""}`}
											tip={`Copy ${what.toLowerCase()}`}
											onClick={() => copy(copyText, what)}
										>
											<CopyIcon />
										</IconButton>
									) : null}
									<button
										type="button"
										className={styles.secondary}
										disabled={pending}
										aria-label={`Turn off ${KIND_LABEL[invite.kind].toLowerCase()}${name ? ` ${name}` : ""}`}
										onClick={() =>
											start(async () =>
												after(await turnOffInvite(eventId, invite.id)),
											)
										}
									>
										Turn off
									</button>
								</div>
							</li>
						);
					})}
				</ul>
			)}

			{adding === null ? (
				<div className={styles.inviteButtons}>
					<button
						type="button"
						className={styles.secondary}
						onClick={() => setAdding("link")}
					>
						New share link
					</button>
					<button
						type="button"
						className={styles.secondary}
						onClick={() => setAdding("code")}
					>
						New access code
					</button>
					<button
						type="button"
						className={styles.secondary}
						onClick={() => setAdding("email")}
					>
						Invite by email
					</button>
				</div>
			) : (
				<AddInvite
					kind={adding}
					inviteMail={inviteMail}
					pending={pending}
					onCancel={() => {
						setAdding(null);
						setStatus({ tone: "ok", text: "" });
					}}
					onSubmit={(values) =>
						start(async () => {
							const result =
								adding === "link"
									? await createInviteLink(eventId, ticketId, values)
									: adding === "code"
										? await createAccessCode(eventId, ticketId, values)
										: await inviteByEmail(eventId, ticketId, values.emails);
							after(result, () => setAdding(null));
						})
					}
				/>
			)}

			<p
				className={status.tone === "error" ? styles.fieldError : styles.hint}
				role={status.tone === "error" ? "alert" : "status"}
			>
				{status.text}
			</p>
		</div>
	);
}

type Values = {
	label: string;
	maxUses: string;
	expires: string;
	code: string;
	emails: string;
};

function AddInvite({
	kind,
	inviteMail,
	pending,
	onCancel,
	onSubmit,
}: {
	kind: "link" | "code" | "email";
	inviteMail: InviteMail | null;
	pending: boolean;
	onCancel: () => void;
	onSubmit: (values: Values) => void;
}) {
	const id = useId();
	const [values, setValues] = useState<Values>({
		label: "",
		maxUses: "",
		expires: "",
		code: "",
		emails: "",
	});
	const set = (next: Partial<Values>) =>
		setValues((current) => ({ ...current, ...next }));
	const allowance = inviteMail ? allowanceText(inviteMail) : null;

	return (
		<form
			className={styles.inviteForm}
			aria-label={
				kind === "link"
					? "New share link"
					: kind === "code"
						? "New access code"
						: "Invite by email"
			}
			onSubmit={(e) => {
				e.preventDefault();
				onSubmit(values);
			}}
		>
			{kind === "email" ? (
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}emails`}>
						Emails
					</label>
					<textarea
						id={`${id}emails`}
						className={`${styles.input} ${styles.textarea}`}
						rows={3}
						value={values.emails}
						placeholder="asha@example.com, ravi@example.com"
						autoComplete="off"
						spellCheck={false}
						onChange={(e) => set({ emails: e.target.value })}
						aria-describedby={
							allowance ? `${id}emailsh ${id}emailsl` : `${id}emailsh`
						}
					/>
					<p className={styles.hint} id={`${id}emailsh`}>
						Up to 50, separated by commas or new lines.
					</p>
					{allowance ? (
						<p className={styles.hint} id={`${id}emailsl`}>
							{allowance}
							{inviteMail?.kind === "limited" &&
							(inviteMail.paused ||
								(inviteMail.inOrg && !inviteMail.verified)) ? (
								<>
									{" "}
									<Link href="/contact" className={styles.inlineLink}>
										Contact us
									</Link>
								</>
							) : null}
						</p>
					) : null}
				</div>
			) : (
				<>
					{kind === "link" ? (
						<div className={styles.field}>
							<label className={styles.label} htmlFor={`${id}label`}>
								Name
								<span className={styles.optional}> (optional)</span>
							</label>
							<input
								id={`${id}label`}
								className={styles.input}
								value={values.label}
								maxLength={60}
								placeholder="Speakers"
								autoComplete="off"
								onChange={(e) => set({ label: e.target.value })}
							/>
						</div>
					) : (
						<div className={styles.field}>
							<label className={styles.label} htmlFor={`${id}code`}>
								Code
								<span className={styles.optional}> (optional)</span>
							</label>
							<input
								id={`${id}code`}
								className={`${styles.input} ${styles.codeInput}`}
								value={values.code}
								maxLength={32}
								placeholder="Blank makes one"
								autoComplete="off"
								autoCapitalize="characters"
								spellCheck={false}
								onChange={(e) =>
									set({
										code: e.target.value
											.toUpperCase()
											.replace(/[^A-Z0-9]/g, ""),
									})
								}
								aria-describedby={`${id}codeh`}
							/>
							<p className={styles.hint} id={`${id}codeh`}>
								6 to 32 letters and digits.
							</p>
						</div>
					)}
					<div className={styles.numberRow}>
						<label className={styles.numberLabel} htmlFor={`${id}max`}>
							Most uses
							<span className={styles.optional}> (optional)</span>
						</label>
						<input
							id={`${id}max`}
							className={`${styles.input} ${styles.number}`}
							inputMode="numeric"
							autoComplete="off"
							value={values.maxUses}
							maxLength={6}
							onChange={(e) =>
								set({ maxUses: e.target.value.replace(/[^\d]/g, "") })
							}
						/>
					</div>
					<div className={styles.numberRow}>
						<label className={styles.numberLabel} htmlFor={`${id}ends`}>
							Ends
							<span className={styles.optional}> (optional)</span>
						</label>
						<input
							id={`${id}ends`}
							type="datetime-local"
							className={`${styles.input} ${styles.when}`}
							value={values.expires}
							onChange={(e) => set({ expires: e.target.value })}
						/>
					</div>
				</>
			)}
			<div className={styles.inviteButtons}>
				<button
					type="submit"
					className={styles.primary}
					disabled={pending}
					aria-busy={pending || undefined}
				>
					{kind === "email" ? "Send invitations" : "Create"}
				</button>
				<button
					type="button"
					className={styles.secondary}
					disabled={pending}
					onClick={onCancel}
				>
					Cancel
				</button>
			</div>
		</form>
	);
}
