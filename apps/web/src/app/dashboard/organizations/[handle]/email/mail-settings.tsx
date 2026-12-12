"use client";

import type { MailServerField } from "@makemyevent/core";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { SwitchRow } from "@/app/dashboard/[event]/edit/switch-row";
import { Popup } from "@/app/dashboard/popup";
import { ErrorIcon } from "@/components/error-icon";
import type { MailSaveResult, MailTestResult } from "./mail-actions";
import styles from "./mail.module.css";

export type SavedMail = {
	host: string;
	port: number;
	username: string;
	fromAddress: string;
} | null;

type SaveAction = (
	previous: MailSaveResult,
	form: FormData,
) => Promise<MailSaveResult>;
type TestAction = (previous: MailTestResult) => Promise<MailTestResult>;

/**
 * The card's buttons: Set up or Change, which opens the popup, and, once a
 * server is saved, a test email to the person pressing it.
 */
export function MailActions({
	saved,
	save,
	test,
}: {
	saved: SavedMail;
	save: SaveAction;
	test: TestAction;
}) {
	const [open, setOpen] = useState(false);
	const [tested, testAction, testing] = useActionState(test, null);
	return (
		<>
			<div className={styles.headActions}>
				{saved ? (
					<form action={testAction}>
						<button
							type="submit"
							className={styles.secondary}
							disabled={testing}
							aria-busy={testing || undefined}
						>
							{testing ? "Sending…" : "Send a test email"}
						</button>
					</form>
				) : null}
				<button
					type="button"
					className={saved ? styles.secondary : styles.primary}
					onClick={() => setOpen(true)}
				>
					{saved ? "Change" : "Set up"}
				</button>
			</div>
			{tested ? (
				tested.ok ? (
					<p className={styles.sent} role="status">
						Sent to {tested.to}. If it isn't there in a minute, look in spam.
					</p>
				) : (
					<p className={styles.fieldError} role="alert">
						<ErrorIcon />
						{tested.message}
					</p>
				)
			) : null}
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title="Custom mail"
				className={styles.popup}
			>
				<MailForm
					saved={saved}
					save={save}
					onDone={() => setOpen(false)}
					onCancel={() => setOpen(false)}
				/>
			</Popup>
		</>
	);
}

function MailForm({
	saved,
	save,
	onDone,
	onCancel,
}: {
	saved: SavedMail;
	save: SaveAction;
	onDone: () => void;
	onCancel: () => void;
}) {
	const [state, formAction, pending] = useActionState(save, null);
	const [on, setOn] = useState(saved !== null);
	const [shown, setShown] = useState(false);
	// Held here, so it survives the form being reset after a refusal.
	const [password, setPassword] = useState("");
	const id = useId();
	const ref = useRef<HTMLFormElement>(null);
	const failed = state && !state.ok ? state : null;
	// After a refusal the form is reset to these: what was just typed.
	const typed = failed?.values;

	useEffect(() => {
		if (state?.ok) onDone();
	}, [state, onDone]);
	// The field to fix gets focus, so it's read out and can be typed into.
	useEffect(() => {
		if (!failed?.field) return;
		ref.current
			?.querySelector<HTMLInputElement>(`[name="${failed.field}"]`)
			?.focus();
	}, [failed]);

	const error = (field: MailServerField) =>
		failed?.field === field ? failed.message : undefined;
	const describe = (field: MailServerField, help: boolean) =>
		[
			help ? `${id}${field}-help` : "",
			error(field) ? `${id}${field}-error` : "",
		]
			.filter(Boolean)
			.join(" ") || undefined;

	const field = (
		name: MailServerField,
		label: string,
		props: React.InputHTMLAttributes<HTMLInputElement>,
		help?: string,
	) => (
		<div className={styles.field}>
			<label className={styles.label} htmlFor={`${id}${name}`}>
				{label}
			</label>
			<input
				id={`${id}${name}`}
				name={name}
				className={styles.input}
				aria-invalid={error(name) ? true : undefined}
				aria-describedby={describe(name, Boolean(help))}
				disabled={pending}
				spellCheck={false}
				autoCapitalize="off"
				autoCorrect="off"
				{...props}
			/>
			{help ? (
				<p className={styles.help} id={`${id}${name}-help`}>
					{help}
				</p>
			) : null}
			{error(name) ? (
				<p className={styles.fieldError} id={`${id}${name}-error`}>
					<ErrorIcon />
					{error(name)}
				</p>
			) : null}
		</div>
	);

	return (
		<form ref={ref} className={styles.form} action={formAction} noValidate>
			<SwitchRow
				label="Send from your own mail server"
				checked={on}
				onChange={setOn}
				disabled={pending}
			/>
			{on ? <input type="hidden" name="enabled" value="on" /> : null}
			{on ? (
				<fieldset className={styles.group} disabled={pending}>
					<legend>Your mail server (SMTP)</legend>
					{field("host", "SMTP server", {
						defaultValue: typed?.host ?? saved?.host ?? "",
						placeholder: "smtp.gmail.com",
						autoComplete: "off",
						required: true,
					})}
					{field(
						"port",
						"Port",
						{
							defaultValue: typed?.port ?? String(saved?.port ?? 587),
							inputMode: "numeric",
							autoComplete: "off",
							required: true,
						},
						"587, or 465.",
					)}
					{field("username", "Username", {
						defaultValue: typed?.username ?? saved?.username ?? "",
						placeholder: "you@yourclub.com",
						autoComplete: "off",
						required: true,
					})}
					<div className={styles.field}>
						<label className={styles.label} htmlFor={`${id}password`}>
							Password
						</label>
						<div className={styles.reveal}>
							<input
								id={`${id}password`}
								name="password"
								type={shown ? "text" : "password"}
								value={password}
								onChange={(event) => setPassword(event.target.value)}
								className={styles.input}
								aria-invalid={error("password") ? true : undefined}
								aria-describedby={describe("password", true)}
								// Not the person's own password: never offered by a
								// password manager, never saved by one.
								autoComplete="new-password"
								placeholder={saved ? "Saved. Leave empty to keep it" : ""}
								disabled={pending}
								required={!saved}
							/>
							<button
								type="button"
								className={styles.secondary}
								aria-pressed={shown}
								onClick={() => setShown((was) => !was)}
							>
								{shown ? "Hide" : "Show"}
							</button>
						</div>
						<p className={styles.help} id={`${id}password-help`}>
							For Gmail or Outlook, an app password made in your account's
							security settings, not your usual one.
						</p>
						{error("password") ? (
							<p className={styles.fieldError} id={`${id}password-error`}>
								<ErrorIcon />
								{error("password")}
							</p>
						) : null}
					</div>
					{field(
						"fromAddress",
						"From address",
						{
							type: "email",
							defaultValue: typed?.fromAddress ?? saved?.fromAddress ?? "",
							placeholder: "tickets@yourclub.com",
							autoComplete: "off",
							required: true,
						},
						"Guests see this as the sender. It must be one this login may send from.",
					)}
				</fieldset>
			) : (
				<p className={styles.note}>
					Guest emails come from MakeMyEvent's address, with replies going to
					the event's host.
					{saved
						? " Your saved mail server and its login are deleted when you save."
						: null}
				</p>
			)}
			{failed && !failed.field ? (
				<p className={styles.fieldError} role="alert">
					<ErrorIcon />
					{failed.message}
				</p>
			) : null}
			<div className={styles.actions}>
				<button
					type="submit"
					className={styles.primary}
					disabled={pending}
					aria-busy={pending || undefined}
				>
					{pending ? (on ? "Checking the server…" : "Saving…") : "Save"}
				</button>
				<button
					type="button"
					className={styles.secondary}
					onClick={onCancel}
					disabled={pending}
				>
					Cancel
				</button>
			</div>
		</form>
	);
}
