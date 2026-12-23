"use client";

import {
	type PostEmailKind,
	utcToZoned,
	zonedToUtc,
	zoneShort,
} from "@makemyevent/core";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { sendPostEventTest, setPostEventSending } from "./actions";
import type { EmailDraft } from "./email-editor";
import styles from "./sending-panel.module.css";

/** Where the email stands, as the page read it. */
export type SendingInfo = {
	/** ISO; null while it is off. */
	sendAt: string | null;
	firstSentAt: string | null;
	/** Guests it goes to now (less those who unsubscribed). */
	audience: number;
	report: {
		sent: number;
		delivered: number;
		bounced: number;
		failed: number;
	} | null;
	timeZone: string;
	/** Saved at least once: there is a row to turn on. */
	saved: boolean;
	/** Only a published event's guests are emailed. */
	published: boolean;
};

const LATE_DAYS = 30;
const count = new Intl.NumberFormat("en-IN");

function whenText(at: Date, timeZone: string): string {
	const text = new Intl.DateTimeFormat("en-US", {
		timeZone,
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	}).format(at);
	const zone = zoneShort(at, timeZone);
	return zone ? `${text} ${zone}` : text;
}

function dayText(at: Date, timeZone: string): string {
	return new Intl.DateTimeFormat("en-US", {
		timeZone,
		month: "short",
		day: "numeric",
	}).format(at);
}

function guests(n: number): string {
	return `${count.format(n)} ${n === 1 ? "guest" : "guests"}`;
}

/**
 * When the thank-you or sorry email goes, beside the email: Send now (asked
 * twice), at a time, or off; a test to me; and once sent, who got it and
 * whether guests checked in late still get it.
 *
 *   Off                Scheduled            Sent
 *   ○ Send now         Sends Dec 24 …       Sent 40 · Delivered 38
 *   ○ At a time        [Send now instead]   Late check-ins get it until …
 *   [Send to 42]       [Turn off]           [Stop late sends]
 *   [Send a test to me]
 */
export function SendingPanel({
	eventId,
	kind,
	draft,
	dirty,
	info,
}: {
	eventId: string;
	kind: PostEmailKind;
	draft: EmailDraft;
	dirty: boolean;
	info: SendingInfo;
}) {
	const router = useRouter();
	const id = useId();
	const { timeZone } = info;
	const [mode, setMode] = useState<"now" | "at">("now");
	const tomorrow = utcToZoned(
		new Date(Date.now() + 24 * 60 * 60 * 1000),
		timeZone,
	);
	const [date, setDate] = useState(tomorrow.date);
	const [time, setTime] = useState("10:00");
	const [confirming, setConfirming] = useState(false);
	const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
		null,
	);
	const [pending, start] = useTransition();
	const [testing, startTest] = useTransition();

	const sendAt = info.sendAt ? new Date(info.sendAt) : null;
	const firstSent = info.firstSentAt ? new Date(info.firstSentAt) : null;
	const lateUntil = firstSent
		? new Date(firstSent.getTime() + LATE_DAYS * 24 * 60 * 60 * 1000)
		: null;
	// Late check-ins get the thank-you; the sorry email goes once.
	const late = kind === "thank_you";
	const lateOpen =
		late && lateUntil !== null && lateUntil.getTime() > Date.now();
	const at =
		mode === "at" && date && time ? zonedToUtc(date, time, timeZone) : null;

	function change(
		choice: { mode: "off" } | { mode: "now" } | { mode: "at"; at: string },
	) {
		setMessage(null);
		start(async () => {
			const result = await setPostEventSending(eventId, kind, choice);
			setMessage({ ok: result.ok, text: result.message });
			if (result.ok) {
				setConfirming(false);
				router.refresh();
			}
		});
	}

	const test = (
		<button
			type="button"
			className={styles.secondary}
			disabled={testing}
			onClick={() => {
				setMessage(null);
				startTest(async () => {
					const result = await sendPostEventTest(eventId, { kind, ...draft });
					setMessage({ ok: result.ok, text: result.message });
				});
			}}
		>
			{testing ? "Sending a test…" : "Send a test to me"}
		</button>
	);

	const said = message ? (
		<p
			className={message.ok ? styles.done : styles.error}
			role={message.ok ? "status" : "alert"}
		>
			{message.text}
		</p>
	) : null;

	const saveFirst = dirty ? (
		<p className={styles.note}>
			Save your changes first: the saved words are the ones sent.
		</p>
	) : null;

	// Sent: the report, and late check-ins (the thank-you's).
	if (firstSent && info.report) {
		const r = info.report;
		return (
			<section className={styles.panel} aria-labelledby={`${id}-title`}>
				<h3 className={styles.title} id={`${id}-title`}>
					Sent
				</h3>
				<p className={styles.note}>
					First sent {whenText(firstSent, timeZone)}.
				</p>
				<dl className={styles.report}>
					<div className={styles.fact}>
						<dt>Sent</dt>
						<dd>{count.format(r.sent)}</dd>
					</div>
					<div className={styles.fact}>
						<dt>Delivered</dt>
						<dd>{count.format(r.delivered)}</dd>
					</div>
					<div className={styles.fact}>
						<dt>Bounced</dt>
						<dd>{count.format(r.bounced)}</dd>
					</div>
					<div className={styles.fact}>
						<dt>Not sent</dt>
						<dd>{count.format(r.failed)}</dd>
					</div>
				</dl>
				{lateOpen && lateUntil ? (
					<>
						<p className={styles.note}>
							{sendAt
								? `Guests checked in late get it too, until ${dayText(lateUntil, timeZone)}.`
								: `Late sends are off. Guests checked in late won't get it.`}
						</p>
						<div className={styles.actions}>
							{sendAt ? (
								<button
									type="button"
									className={styles.secondary}
									disabled={pending}
									onClick={() => change({ mode: "off" })}
								>
									Stop late sends
								</button>
							) : (
								<button
									type="button"
									className={styles.secondary}
									disabled={pending || dirty}
									onClick={() => change({ mode: "now" })}
								>
									Send to late check-ins
								</button>
							)}
							{test}
						</div>
						{sendAt ? null : saveFirst}
					</>
				) : (
					<div className={styles.actions}>{test}</div>
				)}
				{said}
			</section>
		);
	}

	// Scheduled, not sent yet.
	if (sendAt) {
		return (
			<section className={styles.panel} aria-labelledby={`${id}-title`}>
				<h3 className={styles.title} id={`${id}-title`}>
					When it goes
				</h3>
				<div className={styles.status} role="status">
					<p className={styles.statusTitle}>
						{sendAt.getTime() <= Date.now()
							? `Sending to ${guests(info.audience)}`
							: `Sends ${whenText(sendAt, timeZone)} to ${guests(info.audience)}`}
					</p>
					<p className={styles.note}>
						{late
							? `Guests checked in late get it too, for ${LATE_DAYS} days.`
							: "Guests checked in before then won't get it."}
					</p>
				</div>
				{saveFirst ?? (
					<p className={styles.note}>Changes you save now are what goes.</p>
				)}
				<div className={styles.actions}>
					{sendAt.getTime() > Date.now() ? (
						<button
							type="button"
							className={styles.primary}
							disabled={pending || dirty}
							onClick={() => change({ mode: "now" })}
						>
							Send now instead
						</button>
					) : null}
					<button
						type="button"
						className={styles.secondary}
						disabled={pending}
						onClick={() => change({ mode: "off" })}
					>
						Turn off
					</button>
					{test}
				</div>
				{said}
			</section>
		);
	}

	// Off.
	const blocked =
		info.audience === 0
			? ""
			: !info.published
				? "Publish the event first: this email goes to its guests."
				: mode === "at" && !at
					? "Choose a day and time."
					: mode === "at" && at && at.getTime() <= Date.now() + 60_000
						? "Choose a time in the future, or Send now."
						: null;
	return (
		<section className={styles.panel} aria-labelledby={`${id}-title`}>
			<h3 className={styles.title} id={`${id}-title`}>
				When it goes
			</h3>
			<p className={styles.note}>
				{info.audience === 0
					? late
						? "Off. No one is left to send it to: no guest was checked in, or those who were unsubscribed."
						: "Off. No one is left to send it to: every confirmed guest was checked in, or unsubscribed."
					: late
						? `Off. It goes to ${guests(info.audience)} once you choose when, and to guests checked in late for ${LATE_DAYS} days after.`
						: `Off. It goes once, to the ${guests(info.audience)} not checked in when it's sent.`}
			</p>
			<fieldset className={styles.choices}>
				<legend className={styles.fieldLabel}>Send</legend>
				<label className={styles.choice}>
					<input
						className={styles.radio}
						type="radio"
						name={`${id}-when`}
						checked={mode === "now"}
						onChange={() => {
							setMode("now");
							setConfirming(false);
						}}
					/>
					<span className={styles.choiceText}>
						<span className={styles.choiceTitle}>Now</span>
					</span>
				</label>
				<label className={styles.choice}>
					<input
						className={styles.radio}
						type="radio"
						name={`${id}-when`}
						checked={mode === "at"}
						onChange={() => {
							setMode("at");
							setConfirming(false);
						}}
					/>
					<span className={styles.choiceText}>
						<span className={styles.choiceTitle}>At a time</span>
						<span className={styles.note}>
							On the event's clock (
							{zoneShort(new Date(), timeZone) || timeZone}).
						</span>
					</span>
				</label>
				{mode === "at" ? (
					<div className={styles.at}>
						<label className={styles.field}>
							<span className={styles.fieldLabel}>Day</span>
							<input
								className={styles.input}
								type="date"
								value={date}
								onChange={(e) => setDate(e.target.value)}
							/>
						</label>
						<label className={styles.field}>
							<span className={styles.fieldLabel}>Time</span>
							<input
								className={styles.input}
								type="time"
								value={time}
								onChange={(e) => setTime(e.target.value)}
							/>
						</label>
					</div>
				) : null}
			</fieldset>
			{saveFirst}
			{!info.saved && !dirty ? (
				<p className={styles.note}>
					The ready-made words are saved when you send.
				</p>
			) : null}
			{blocked && !dirty ? <p className={styles.note}>{blocked}</p> : null}
			{confirming ? (
				<div className={styles.confirm}>
					<p className={styles.confirmText}>
						Send to {guests(info.audience)} now? It can't be taken back.
					</p>
					<div className={styles.actions}>
						<button
							type="button"
							className={styles.primary}
							disabled={pending}
							onClick={() => change({ mode: "now" })}
						>
							{pending ? "Sending…" : "Send now"}
						</button>
						<button
							type="button"
							className={styles.secondary}
							disabled={pending}
							onClick={() => setConfirming(false)}
						>
							Cancel
						</button>
					</div>
				</div>
			) : (
				<div className={styles.actions}>
					<button
						type="button"
						className={styles.primary}
						disabled={pending || dirty || blocked !== null}
						onClick={() =>
							mode === "now"
								? setConfirming(true)
								: at && change({ mode: "at", at: at.toISOString() })
						}
					>
						{mode === "now"
							? info.audience === 0
								? "Send now"
								: `Send to ${guests(info.audience)}`
							: pending
								? "Scheduling…"
								: "Schedule"}
					</button>
					{test}
				</div>
			)}
			{said}
		</section>
	);
}
