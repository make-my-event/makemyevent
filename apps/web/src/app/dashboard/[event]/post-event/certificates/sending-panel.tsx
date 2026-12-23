"use client";

import { utcToZoned, zonedToUtc, zoneShort } from "@makemyevent/core";
import { useRouter } from "next/navigation";
import {
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	useTransition,
} from "react";
import { PickMenu } from "@/components/ui/pick-menu";
import dialog from "../../../create-event.module.css";
import { Popup } from "../../../popup";
import styles from "./certificates.module.css";
import { changeCertificateName, decideCertificateName } from "./name-fixes";
import {
	type IssueList,
	cancelCertificateSending,
	certificateIssues,
	reissueCertificate,
	resendCertificate,
	revokeCertificate,
	type SendingChoice,
	saveCertificateSending,
	sendCertificateTest,
} from "./sending";

/** What the report counts; lib/certificate-report.ts IssueStats. */
export type SendingStats = IssueList["stats"];
type IssueRow = IssueList["rows"][number];
type FixRow = IssueList["fixes"][number];

export type SendingState = {
	mode: "after_end" | "at" | null;
	sendAt: string | null;
	followUp: boolean;
	firstSentAt: string | null;
	/** When it first goes, by its saved choice. */
	due: string | null;
	stats: SendingStats;
};

const count = new Intl.NumberFormat("en-IN");

/** Refreshed this often while a send is under way, for so long. */
const POLL_MS = 4000;
const POLL_TIMES = 20;

const STATUS: Record<IssueRow["status"], { label: string; tone: string }> = {
	waiting: { label: "Waiting to email", tone: "muted" },
	sent: { label: "Emailed", tone: "muted" },
	delivered: { label: "Delivered", tone: "good" },
	viewed: { label: "Viewed", tone: "good" },
	bounced: { label: "Bounced", tone: "alert" },
	spam: { label: "Marked as spam", tone: "alert" },
	failed: { label: "Couldn't email", tone: "alert" },
	revoked: { label: "Revoked", tone: "muted" },
};

function whenText(iso: string, timeZone: string): string {
	const at = new Date(iso);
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

/**
 * Sending one certificate: when it goes and a test to me, then, once it
 * has gone, what became of each guest's.
 */
export function SendingPanel({
	eventId,
	certificateId,
	certificateName,
	hasDesign,
	rulesDirty,
	matching,
	published,
	over,
	timeZone,
	sending,
	initial,
}: {
	eventId: string;
	certificateId: string;
	certificateName: string;
	hasDesign: boolean;
	/** Who gets it has unsaved changes. */
	rulesDirty: boolean;
	/** How many get it by the saved rules, now. */
	matching: number;
	published: boolean;
	/** When the event is over, as sending counts it. */
	over: string | null;
	timeZone: string;
	sending: SendingState;
	/** The report, as the page loaded it, for the certificate open then. */
	initial: IssueList | null;
}) {
	const router = useRouter();
	const now = Date.now();
	const underWay =
		!sending.firstSentAt &&
		sending.due !== null &&
		new Date(sending.due).getTime() <= now;
	const [list, setList] = useState<IssueList | null>(initial);

	useEffect(() => setList(initial), [initial]);

	// Opened from the list: its report is fetched.
	useEffect(() => {
		if (initial || !sending.firstSentAt) return;
		let live = true;
		certificateIssues(eventId, certificateId).then((got) => {
			if (live) setList(got);
		});
		return () => {
			live = false;
		};
	}, [eventId, certificateId, initial, sending.firstSentAt]);

	// While it is being sent, the page catches up on its own for a while.
	// Each refresh waits for the one before to land: a new one cancels one
	// still on its way, so on a slow connection none would ever arrive.
	const waiting = underWay || (list?.stats.waiting ?? 0) > 0;
	const [refreshing, startRefresh] = useTransition();
	const polls = useRef(0);
	useEffect(() => {
		if (!waiting) polls.current = 0;
	}, [waiting]);
	useEffect(() => {
		if (!waiting || refreshing || polls.current >= POLL_TIMES) return;
		const timer = setTimeout(() => {
			polls.current++;
			startRefresh(() => router.refresh());
		}, POLL_MS);
		return () => clearTimeout(timer);
	}, [waiting, refreshing, router]);

	if (sending.firstSentAt)
		return (
			<Report
				eventId={eventId}
				certificateId={certificateId}
				firstSentAt={sending.firstSentAt}
				followUp={sending.followUp}
				timeZone={timeZone}
				list={list}
			/>
		);
	if (underWay)
		return (
			<div className={styles.sendStatus} role="status">
				<p className={styles.sendStatusTitle}>Sending now</p>
				<p className={styles.note}>
					Each guest who gets it is being issued theirs and emailed. This page
					updates as it goes.
				</p>
			</div>
		);
	return (
		<Setup
			eventId={eventId}
			certificateId={certificateId}
			certificateName={certificateName}
			hasDesign={hasDesign}
			rulesDirty={rulesDirty}
			matching={matching}
			published={published}
			over={over}
			timeZone={timeZone}
			sending={sending}
		/>
	);
}

// ---- Before it goes ---------------------------------------------------------

function Setup({
	eventId,
	certificateId,
	certificateName,
	hasDesign,
	rulesDirty,
	matching,
	published,
	over,
	timeZone,
	sending,
}: {
	eventId: string;
	certificateId: string;
	certificateName: string;
	hasDesign: boolean;
	rulesDirty: boolean;
	matching: number;
	published: boolean;
	over: string | null;
	timeZone: string;
	sending: SendingState;
}) {
	const router = useRouter();
	const id = useId();
	const ended = over !== null && new Date(over).getTime() <= Date.now();
	const start = sending.sendAt
		? utcToZoned(new Date(sending.sendAt), timeZone)
		: { date: "", time: "" };
	const [mode, setMode] = useState<SendingChoice["mode"]>(
		sending.mode === "at" ? "at" : "after_end",
	);
	const [date, setDate] = useState(start.date);
	const [time, setTime] = useState(start.time);
	const [followUp, setFollowUp] = useState(sending.followUp);
	const [confirming, setConfirming] = useState(false);
	const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
		null,
	);
	const [testing, startTest] = useTransition();
	const [cancelling, startCancel] = useTransition();

	const afterEnd = over
		? new Date(new Date(over).getTime() + 2 * 60 * 60 * 1000).toISOString()
		: null;
	// Long over already: "after the event ends" goes as soon as it is set.
	const afterEndPassed =
		afterEnd !== null && new Date(afterEnd).getTime() <= Date.now();
	const goesNow = mode === "now" || (mode === "after_end" && afterEndPassed);
	const at =
		mode === "at" && date && time ? zonedToUtc(date, time, timeZone) : null;
	const blocked = !hasDesign
		? "Upload a design first."
		: !published
			? "Publish the event first: certificates go to its guests."
			: rulesDirty
				? "Save who gets it first."
				: mode === "now" && !ended
					? "Send now opens once the event has ended."
					: mode === "after_end" && !afterEnd
						? "Set the event's date first, or choose a time."
						: mode === "at" && !at
							? "Choose a day and time."
							: mode === "at" && !over
								? "Set the event's date first: certificates go after it ends."
								: mode === "at" && at && at < new Date(over as string)
									? "Choose a time after the event ends."
									: null;
	const scheduled = sending.mode !== null && sending.due;

	function choice(): SendingChoice {
		return {
			mode,
			at: mode === "at" && at ? at.toISOString() : null,
			followUp,
		};
	}

	return (
		<div className={styles.sending}>
			{scheduled ? (
				<div className={styles.sendStatus} role="status">
					<p className={styles.sendStatusTitle}>
						Scheduled for {whenText(sending.due as string, timeZone)}
					</p>
					<p className={styles.note}>
						Whoever matches who gets it then is issued theirs and emailed.
						{sending.followUp
							? " Guests who qualify later get theirs too, for 30 days."
							: ""}
					</p>
				</div>
			) : null}

			<fieldset className={styles.whenChoices}>
				<legend className={styles.fieldLabel}>When it is sent</legend>
				<label className={styles.whenChoice}>
					<input
						className={styles.whenRadio}
						type="radio"
						name={`${id}-when`}
						checked={mode === "after_end"}
						onChange={() => setMode("after_end")}
					/>
					<span className={styles.whenText}>
						<span className={styles.whenTitle}>After the event ends</span>
						<span className={styles.note}>
							{afterEndPassed
								? "Two hours after it ends, so late check-ins count. That has passed, so it goes right away."
								: afterEnd
									? `Two hours after it ends, so late check-ins count: ${whenText(afterEnd, timeZone)}.`
									: "Two hours after it ends, once the event has a date."}
						</span>
					</span>
				</label>
				<label className={styles.whenChoice}>
					<input
						className={styles.whenRadio}
						type="radio"
						name={`${id}-when`}
						checked={mode === "at"}
						onChange={() => setMode("at")}
					/>
					<span className={styles.whenText}>
						<span className={styles.whenTitle}>At a time</span>
						<span className={styles.note}>
							After the event ends
							{over ? ` (${whenText(over, timeZone)})` : ""}, on the event's
							clock ({zoneShort(new Date(), timeZone) || timeZone}).
						</span>
					</span>
				</label>
				{mode === "at" ? (
					<div className={styles.whenAt}>
						<label className={styles.whenField}>
							<span className={styles.fieldLabel}>Day</span>
							<input
								className={styles.sendInput}
								type="date"
								value={date}
								onChange={(e) => setDate(e.target.value)}
							/>
						</label>
						<label className={styles.whenField}>
							<span className={styles.fieldLabel}>Time</span>
							<input
								className={styles.sendInput}
								type="time"
								value={time}
								onChange={(e) => setTime(e.target.value)}
							/>
						</label>
					</div>
				) : null}
				<label
					className={styles.whenChoice}
					data-disabled={!ended || undefined}
				>
					<input
						className={styles.whenRadio}
						type="radio"
						name={`${id}-when`}
						checked={mode === "now"}
						disabled={!ended}
						onChange={() => setMode("now")}
					/>
					<span className={styles.whenText}>
						<span className={styles.whenTitle}>Now</span>
						<span className={styles.note}>
							{ended
								? "Right away, to everyone who gets it."
								: "Opens once the event has ended."}
						</span>
					</span>
				</label>
			</fieldset>

			<label className={styles.followUp}>
				<input
					type="checkbox"
					className={styles.checkbox}
					checked={followUp}
					onChange={(e) => setFollowUp(e.target.checked)}
				/>
				<span className={styles.whenText}>
					<span className={styles.whenTitle}>
						Keep sending to guests who qualify later
					</span>
					<span className={styles.note}>
						For 30 days after the first send: a late check-in, say, or a guest
						you pick by hand.
					</span>
				</span>
			</label>

			{message ? (
				<p
					className={message.ok ? styles.sendDone : styles.sendError}
					role={message.ok ? "status" : "alert"}
				>
					{message.text}
				</p>
			) : null}
			{blocked ? <p className={styles.note}>{blocked}</p> : null}

			<div className={styles.sendActions}>
				<button
					type="button"
					className={styles.secondary}
					disabled={!hasDesign || testing}
					aria-busy={testing || undefined}
					onClick={() =>
						startTest(async () => {
							const result = await sendCertificateTest(eventId, certificateId);
							setMessage({ ok: result.ok, text: result.message });
						})
					}
				>
					{testing ? "Sending a test…" : "Send a test to me"}
				</button>
				{scheduled ? (
					<button
						type="button"
						className={styles.secondary}
						disabled={cancelling}
						onClick={() =>
							startCancel(async () => {
								const result = await cancelCertificateSending(
									eventId,
									certificateId,
								);
								setMessage({ ok: result.ok, text: result.message });
								if (result.ok) router.refresh();
							})
						}
					>
						Cancel schedule
					</button>
				) : null}
				<button
					type="button"
					className={styles.primary}
					disabled={blocked !== null}
					onClick={() => {
						setMessage(null);
						setConfirming(true);
					}}
				>
					{goesNow ? "Send now" : scheduled ? "Update schedule" : "Schedule"}
				</button>
			</div>

			{confirming ? (
				<ConfirmSend
					name={certificateName}
					matching={matching}
					now={goesNow}
					when={
						goesNow
							? null
							: mode === "at" && at
								? whenText(at.toISOString(), timeZone)
								: afterEnd
									? whenText(afterEnd, timeZone)
									: null
					}
					onClose={() => setConfirming(false)}
					onConfirm={async () => {
						const result = await saveCertificateSending(
							eventId,
							certificateId,
							choice(),
						);
						if (!result.ok) return result.message;
						setConfirming(false);
						setMessage({ ok: true, text: result.message });
						router.refresh();
						return null;
					}}
				/>
			) : null}
		</div>
	);
}

function ConfirmSend({
	name,
	matching,
	now,
	when,
	onClose,
	onConfirm,
}: {
	name: string;
	matching: number;
	now: boolean;
	when: string | null;
	onClose: () => void;
	onConfirm: () => Promise<string | null>;
}) {
	const [error, setError] = useState<string | null>(null);
	const [pending, start] = useTransition();
	const guests =
		matching === 1 ? "1 guest" : `${count.format(matching)} guests`;
	return (
		<Popup
			open
			onClose={onClose}
			title={now ? `Send ${name} to ${guests}?` : `Schedule ${name}?`}
		>
			<p className={dialog.lead}>
				{now
					? `Each gets an email with a link to their own certificate.`
					: `On ${when}, whoever matches who gets it then is emailed theirs. Right now that is ${guests}.`}{" "}
				Emails can't be unsent. You can revoke a certificate afterwards, and its
				page then says so.
			</p>
			{error ? (
				<p className={dialog.error} role="alert">
					{error}
				</p>
			) : null}
			<div className={dialog.actions}>
				<button
					type="button"
					className={dialog.secondary}
					onClick={onClose}
					disabled={pending}
				>
					Cancel
				</button>
				<button
					type="button"
					className={dialog.primary}
					disabled={pending}
					aria-busy={pending || undefined}
					onClick={() => start(async () => setError(await onConfirm()))}
				>
					{pending
						? now
							? "Sending…"
							: "Scheduling…"
						: now
							? `Send to ${guests}`
							: "Schedule"}
				</button>
			</div>
		</Popup>
	);
}

// ---- Once it has gone -------------------------------------------------------

function Report({
	eventId,
	certificateId,
	firstSentAt,
	followUp,
	timeZone,
	list,
}: {
	eventId: string;
	certificateId: string;
	firstSentAt: string;
	followUp: boolean;
	timeZone: string;
	list: IssueList | null;
}) {
	const router = useRouter();
	const [keep, setKeep] = useState(followUp);
	const [saving, startSave] = useTransition();
	const [search, setSearch] = useState("");
	const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
		null,
	);
	const [asking, setAsking] = useState<{
		kind: "revoke" | "reissue";
		row: IssueRow;
	} | null>(null);
	const [renaming, setRenaming] = useState<IssueRow | null>(null);
	const [declining, setDeclining] = useState<FixRow | null>(null);
	const [deciding, setDeciding] = useState(false);
	const followUpOpen =
		Date.now() - new Date(firstSentAt).getTime() < 30 * 24 * 60 * 60 * 1000;

	useEffect(() => setKeep(followUp), [followUp]);

	const rows = useMemo(() => {
		const q = search.trim().toLowerCase();
		if (!list) return [];
		return q
			? list.rows.filter(
					(r) =>
						r.name.toLowerCase().includes(q) ||
						r.email.toLowerCase().includes(q) ||
						r.code.toLowerCase().includes(q),
				)
			: list.rows;
	}, [list, search]);

	async function act(row: IssueRow, value: string) {
		setMessage(null);
		if (value === "copy") {
			await navigator.clipboard.writeText(row.href);
			setMessage({ ok: true, text: `Copied ${row.name}'s link.` });
			return;
		}
		if (value === "open") {
			window.open(row.href, "_blank", "noopener");
			return;
		}
		if (value === "resend") {
			const result = await resendCertificate(eventId, row.id);
			setMessage({ ok: result.ok, text: result.message });
			if (result.ok) router.refresh();
			return;
		}
		if (value === "rename") {
			setRenaming(row);
			return;
		}
		if (value === "revoke" || value === "reissue")
			setAsking({ kind: value, row });
	}

	function approve(fix: FixRow) {
		setMessage(null);
		setDeciding(true);
		decideCertificateName(eventId, fix.id, { approve: true, note: null })
			.then((result) => {
				setMessage({ ok: result.ok, text: result.message });
				if (result.ok) router.refresh();
			})
			.finally(() => setDeciding(false));
	}

	const stats = list?.stats;
	return (
		<div className={styles.sending}>
			<div className={styles.sendStatus}>
				<p className={styles.sendStatusTitle}>
					Sent {whenText(firstSentAt, timeZone)}
				</p>
				{followUpOpen ? (
					<label className={styles.followUp}>
						<input
							type="checkbox"
							className={styles.checkbox}
							checked={keep}
							disabled={saving}
							onChange={(e) => {
								const next = e.target.checked;
								setKeep(next);
								startSave(async () => {
									const result = await saveCertificateSending(
										eventId,
										certificateId,
										{ mode: "after_end", at: null, followUp: next },
									);
									setMessage({ ok: result.ok, text: result.message });
									if (!result.ok) setKeep(!next);
									else router.refresh();
								});
							}}
						/>
						<span className={styles.whenText}>
							<span className={styles.whenTitle}>
								Keep sending to guests who qualify later
							</span>
							<span className={styles.note}>
								Until{" "}
								{whenText(
									new Date(
										new Date(firstSentAt).getTime() + 30 * 24 * 60 * 60 * 1000,
									).toISOString(),
									timeZone,
								)}
								.
							</span>
						</span>
					</label>
				) : null}
			</div>

			{list && list.fixes.length > 0 ? (
				<section className={styles.fixes} aria-labelledby="name-fixes">
					<h4 className={styles.fixesTitle} id="name-fixes">
						Name fixes
						<span className={styles.fixesCount}>
							<span className={styles.srOnly}>, waiting: </span>
							{count.format(list.fixes.length)}
						</span>
					</h4>
					<p className={styles.note}>
						Guests asked for the name on their certificate to change. Approving
						changes the certificate only, at the same link; the guest list keeps
						the name they registered with. Either way, the guest is emailed.
					</p>
					<ul className={styles.fixList}>
						{list.fixes.map((fix) => (
							<li key={fix.id} className={styles.fix}>
								<span className={styles.fixNames}>
									<span className={styles.fixOld}>
										<span className={styles.srOnly}>From </span>
										{fix.oldName}
									</span>
									<span className={styles.fixNew}>
										<span className={styles.srOnly}>to </span>
										{fix.newName}
									</span>
									{fix.reason ? (
										<span className={styles.issueMeta}>“{fix.reason}”</span>
									) : null}
									<span className={styles.issueMeta}>
										Asked {whenText(fix.askedAt, timeZone)}
									</span>
								</span>
								<span className={styles.fixActions}>
									<button
										type="button"
										className={styles.fixDecline}
										disabled={deciding}
										onClick={() => setDeclining(fix)}
									>
										Decline
										<span className={styles.srOnly}> {fix.newName}</span>
									</button>
									<button
										type="button"
										className={styles.fixApprove}
										disabled={deciding}
										aria-busy={deciding || undefined}
										onClick={() => approve(fix)}
									>
										Approve
										<span className={styles.srOnly}> {fix.newName}</span>
									</button>
								</span>
							</li>
						))}
					</ul>
				</section>
			) : null}

			{stats ? (
				<dl className={styles.reportStats}>
					<div>
						<dt>Issued</dt>
						<dd>{count.format(stats.issued)}</dd>
					</div>
					<div>
						<dt>Delivered</dt>
						<dd>{count.format(stats.delivered)}</dd>
					</div>
					<div>
						<dt>Viewed</dt>
						<dd>{count.format(stats.viewed)}</dd>
					</div>
					<div>
						<dt>Bounced</dt>
						<dd>{count.format(stats.bounced)}</dd>
					</div>
					{stats.waiting > 0 ? (
						<div>
							<dt>Waiting</dt>
							<dd>{count.format(stats.waiting)}</dd>
						</div>
					) : null}
					{stats.failed > 0 ? (
						<div>
							<dt>Couldn't email</dt>
							<dd>{count.format(stats.failed)}</dd>
						</div>
					) : null}
					{stats.revoked > 0 ? (
						<div>
							<dt>Revoked</dt>
							<dd>{count.format(stats.revoked)}</dd>
						</div>
					) : null}
				</dl>
			) : null}
			<p className={styles.note}>
				Viewed counts guests who opened their certificate page. Emails carry no
				tracking.
			</p>

			{message ? (
				<p
					className={message.ok ? styles.sendDone : styles.sendError}
					role={message.ok ? "status" : "alert"}
				>
					{message.text}
				</p>
			) : null}

			{!list ? (
				<div className={styles.reportLoading} aria-busy="true">
					<span className={styles.bone} />
					<span className={styles.bone} />
					<span className={styles.bone} />
				</div>
			) : list.total === 0 ? (
				<p className={styles.note}>
					No guest matched who gets it when it was sent.
					{keep ? " Guests who qualify later will get theirs." : ""}
				</p>
			) : (
				<>
					{list.total > 8 ? (
						<input
							className={styles.sendInput}
							type="search"
							placeholder="Find a guest by name, email or ID"
							aria-label="Find a guest"
							value={search}
							onChange={(e) => setSearch(e.target.value)}
						/>
					) : null}
					<ul className={styles.issueList}>
						{rows.map((row) => {
							const status = STATUS[row.status];
							const revoked = row.status === "revoked";
							return (
								<li key={row.id} className={styles.issue}>
									<span className={styles.issueWho}>
										<span className={styles.issueName}>{row.name}</span>
										<span className={styles.issueMeta}>
											{row.email} · {row.code}
										</span>
									</span>
									<span className={styles.chip} data-state={status.tone}>
										{status.label}
									</span>
									<PickMenu
										srLabel={`Actions for ${row.name}:`}
										chevron={false}
										className={styles.issueMenu}
										groups={[
											{
												options: [
													{ value: "open", label: "Open certificate" },
													{ value: "copy", label: "Copy link" },
													...(revoked
														? []
														: [
																{ value: "resend", label: "Email again" },
																{ value: "rename", label: "Change name" },
																{ value: "reissue", label: "Reissue" },
																{ value: "revoke", label: "Revoke" },
															]),
												],
											},
										]}
										onPick={(value) => void act(row, value)}
									>
										Actions
									</PickMenu>
								</li>
							);
						})}
					</ul>
					{search && rows.length === 0 ? (
						<p className={styles.note}>No guest matches “{search}”.</p>
					) : null}
					{list.total > list.rows.length ? (
						<p className={styles.note}>
							Showing {count.format(list.rows.length)} of{" "}
							{count.format(list.total)}.
						</p>
					) : null}
				</>
			)}

			{renaming ? (
				<RenamePopup
					name={renaming.name}
					onClose={() => setRenaming(null)}
					onConfirm={async (name) => {
						const result = await changeCertificateName(
							eventId,
							renaming.id,
							name,
						);
						if (!result.ok) return result.message;
						setRenaming(null);
						setMessage({ ok: true, text: result.message });
						router.refresh();
						return null;
					}}
				/>
			) : null}

			{declining ? (
				<DeclinePopup
					fix={declining}
					onClose={() => setDeclining(null)}
					onConfirm={async (note) => {
						const result = await decideCertificateName(eventId, declining.id, {
							approve: false,
							note,
						});
						if (!result.ok) return result.message;
						setDeclining(null);
						setMessage({ ok: true, text: result.message });
						router.refresh();
						return null;
					}}
				/>
			) : null}

			{asking ? (
				<IssuePopup
					kind={asking.kind}
					name={asking.row.name}
					onClose={() => setAsking(null)}
					onConfirm={async () => {
						const result =
							asking.kind === "revoke"
								? await revokeCertificate(eventId, asking.row.id)
								: await reissueCertificate(eventId, asking.row.id);
						if (!result.ok) return result.message;
						setAsking(null);
						setMessage({ ok: true, text: result.message });
						router.refresh();
						return null;
					}}
				/>
			) : null}
		</div>
	);
}

function IssuePopup({
	kind,
	name,
	onClose,
	onConfirm,
}: {
	kind: "revoke" | "reissue";
	name: string;
	onClose: () => void;
	onConfirm: () => Promise<string | null>;
}) {
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	/** A plain flag, not a transition: the report's polling refresh would
	 * hold a transition's pending state on until polling stops. */
	async function run(work: () => Promise<string | null>) {
		setPending(true);
		try {
			setError(await work());
		} finally {
			setPending(false);
		}
	}
	return (
		<Popup
			open
			onClose={onClose}
			title={
				kind === "revoke"
					? `Revoke ${name}'s certificate?`
					: `Reissue ${name}'s certificate?`
			}
		>
			<p className={dialog.lead}>
				{kind === "revoke"
					? "Their link stays, but says the certificate was revoked, with no downloads. They won't be sent another unless you reissue it."
					: "They get a new certificate, with a new ID, made from the design and their details as they are now, and an email with its link. The old one is revoked."}
			</p>
			{error ? (
				<p className={dialog.error} role="alert">
					{error}
				</p>
			) : null}
			<div className={dialog.actions}>
				<button
					type="button"
					className={dialog.secondary}
					onClick={onClose}
					disabled={pending}
				>
					Cancel
				</button>
				<button
					type="button"
					className={
						kind === "revoke"
							? `${dialog.secondary} ${dialog.discard}`
							: dialog.primary
					}
					disabled={pending}
					aria-busy={pending || undefined}
					onClick={() => void run(onConfirm)}
				>
					{pending
						? kind === "revoke"
							? "Revoking…"
							: "Reissuing…"
						: kind === "revoke"
							? "Revoke certificate"
							: "Reissue and email"}
				</button>
			</div>
		</Popup>
	);
}

/** The organizer corrects a guest's name unasked. */
function RenamePopup({
	name,
	onClose,
	onConfirm,
}: {
	name: string;
	onClose: () => void;
	onConfirm: (name: string) => Promise<string | null>;
}) {
	const [value, setValue] = useState(name);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	/** A plain flag, not a transition: the report's polling refresh would
	 * hold a transition's pending state on until polling stops. */
	async function run(work: () => Promise<string | null>) {
		setPending(true);
		try {
			setError(await work());
		} finally {
			setPending(false);
		}
	}
	const field = useId();
	return (
		<Popup open onClose={onClose} title={`Change ${name}'s name?`}>
			<form
				className={styles.popupForm}
				onSubmit={(e) => {
					e.preventDefault();
					void run(() => onConfirm(value));
				}}
			>
				<p className={dialog.lead}>
					The certificate shows the new name at the same link, with the same ID.
					The guest list keeps the name they registered with. The guest isn't
					emailed.
				</p>
				<div className={dialog.field}>
					<label className={dialog.label} htmlFor={field}>
						Name as it should be printed
					</label>
					<input
						id={field}
						className={dialog.input}
						value={value}
						maxLength={80}
						required
						spellCheck={false}
						autoComplete="off"
						onChange={(e) => setValue(e.target.value)}
					/>
				</div>
				{error ? (
					<p className={dialog.error} role="alert">
						{error}
					</p>
				) : null}
				<div className={dialog.actions}>
					<button
						type="button"
						className={dialog.secondary}
						onClick={onClose}
						disabled={pending}
					>
						Cancel
					</button>
					<button
						type="submit"
						className={dialog.primary}
						disabled={pending || value.trim() === "" || value.trim() === name}
						aria-busy={pending || undefined}
					>
						{pending ? "Changing…" : "Change name"}
					</button>
				</div>
			</form>
		</Popup>
	);
}

/** Declining a guest's name fix, with a note for them if wanted. */
function DeclinePopup({
	fix,
	onClose,
	onConfirm,
}: {
	fix: FixRow;
	onClose: () => void;
	onConfirm: (note: string | null) => Promise<string | null>;
}) {
	const [note, setNote] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	/** A plain flag, not a transition: the report's polling refresh would
	 * hold a transition's pending state on until polling stops. */
	async function run(work: () => Promise<string | null>) {
		setPending(true);
		try {
			setError(await work());
		} finally {
			setPending(false);
		}
	}
	const field = useId();
	return (
		<Popup open onClose={onClose} title={`Keep the name as ${fix.oldName}?`}>
			<form
				className={styles.popupForm}
				onSubmit={(e) => {
					e.preventDefault();
					void run(() => onConfirm(note.trim() === "" ? null : note.trim()));
				}}
			>
				<p className={dialog.lead}>
					They asked for {fix.newName}. They're emailed that the name stays,
					with your note if you write one, and can ask again.
				</p>
				<div className={dialog.field}>
					<label className={dialog.label} htmlFor={field}>
						Note for the guest (optional)
					</label>
					<input
						id={field}
						className={dialog.input}
						value={note}
						maxLength={300}
						autoComplete="off"
						placeholder="For example: please use the name on your ID"
						onChange={(e) => setNote(e.target.value)}
					/>
				</div>
				{error ? (
					<p className={dialog.error} role="alert">
						{error}
					</p>
				) : null}
				<div className={dialog.actions}>
					<button
						type="button"
						className={dialog.secondary}
						onClick={onClose}
						disabled={pending}
					>
						Cancel
					</button>
					<button
						type="submit"
						className={`${dialog.secondary} ${dialog.discard}`}
						disabled={pending}
						aria-busy={pending || undefined}
					>
						{pending ? "Declining…" : "Decline and email"}
					</button>
				</div>
			</form>
		</Popup>
	);
}
