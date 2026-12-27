"use client";

import {
	CERT_NAME_MAX,
	type CertificateDesign,
	type CertificateRules,
	type CertValues,
} from "@makemyevent/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
	useTransition,
} from "react";
import { EditIcon, PlusIcon, TrashIcon, UploadIcon } from "@/components/icons";
import dialog from "../../../create-event.module.css";
import { Popup } from "../../../popup";
import {
	createCertificate,
	deleteCertificate,
	type PickedGuest,
	renameCertificate,
} from "./actions";
import { CertificateSheet } from "./certificate-sheet";
import styles from "./certificates.module.css";
import type { IssueList } from "./sending";
import { SendingPanel, type SendingState } from "./sending-panel";
import {
	type AudienceSample,
	type RuleQuestion,
	type RuleTicket,
	WhoGetsIt,
} from "./who-gets-it";
import { IconButton } from "@/components/ui/icon-button";

export type CertificateRow = {
	id: string;
	name: string;
	design: CertificateDesign;
	rules: CertificateRules;
	/** How many get it, by its saved rules. */
	count: number;
	sending: SendingState;
};

const count = new Intl.NumberFormat("en-IN");

function stateOf(c: CertificateRow): { state: string; label: string } {
	if (!c.design.image) return { state: "empty", label: "Needs a design" };
	const fixes = c.sending.stats.fixes;
	if (c.sending.firstSentAt && fixes > 0)
		return {
			state: "scheduled",
			label: fixes === 1 ? "1 name fix" : `${count.format(fixes)} name fixes`,
		};
	if (c.sending.firstSentAt) return { state: "good", label: "Sent" };
	if (c.sending.mode) return { state: "scheduled", label: "Scheduled" };
	return { state: "draft", label: "Draft" };
}

/**
 * Post Event's certificates: a strip of counts, the list, and the one open
 * beside it, as Tickets.
 *
 *   ┌ Certificates │ Confirmed guests │ Checked in ┐
 *   ┌ Your certificates [+ New] ┐ ┌ Participation   [Rename] [Delete] ┐
 *   │ Participation   Draft     │ │ Design             [Edit design]  │
 *   │ Podium   Needs a design   │ │ the certificate, with a sample    │
 *   └───────────────────────────┘ └───────────────────────────────────┘
 */
export function CertificatesView({
	eventId,
	slug,
	confirmed,
	checkedIn,
	openId,
	mediaBase,
	values,
	tickets,
	questions,
	picked,
	sample,
	published,
	over,
	timeZone,
	issues,
	certificates,
}: {
	eventId: string;
	slug: string;
	confirmed: number;
	checkedIn: number;
	openId: string | null;
	mediaBase: string;
	values: CertValues;
	tickets: RuleTicket[];
	questions: RuleQuestion[];
	picked: PickedGuest[];
	/** Who the open certificate goes to, as the page loaded. */
	sample: (AudienceSample & { id: string }) | null;
	published: boolean;
	over: string | null;
	timeZone: string;
	/** The open certificate's report, as the page loaded it. */
	issues: IssueList | null;
	certificates: CertificateRow[];
}) {
	const router = useRouter();
	const [naming, setNaming] = useState<
		{ mode: "new" } | { mode: "rename"; id: string; name: string } | null
	>(null);
	const [removing, setRemoving] = useState<CertificateRow | null>(null);
	// Chosen here at once; the address follows without a trip to the server.
	const [chosen, setChosen] = useState(openId);
	const open =
		certificates.find((c) => c.id === chosen) ??
		certificates.find((c) => c.id === openId) ??
		certificates[0] ??
		null;
	const here = `/dashboard/${encodeURIComponent(slug)}/post-event/certificates`;
	const designHref = (id: string) => `${here}/${id}/design`;
	const designed = certificates.filter((c) => c.design.image).length;

	// Unsaved rules stay put: the other certificate opens once they are saved
	// or discarded, as on Tickets.
	const dirty = useRef(false);
	const [rulesDirty, setRulesDirty] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const onDirty = useCallback((d: boolean) => {
		dirty.current = d;
		setRulesDirty(d);
		if (!d) setNotice(null);
	}, []);
	function held(): boolean {
		if (!dirty.current) return false;
		setNotice(
			`Save or discard the changes to who gets ${open?.name ?? "this certificate"} first.`,
		);
		return true;
	}

	function choose(id: string) {
		if (id === open?.id || held()) return;
		setChosen(id);
		window.history.replaceState(null, "", `${here}?c=${id}`);
	}

	return (
		<div className={styles.page}>
			<section className={styles.summary} aria-label="Certificates at a glance">
				<div className={styles.stat}>
					<p className={styles.statLabel}>Certificates</p>
					<p className={styles.statValue}>
						{certificates.length}
						<span className={styles.statOf}>
							{certificates.length === 0
								? "none yet"
								: `${designed} with a design`}
						</span>
					</p>
				</div>
				<div className={styles.stat}>
					<p className={styles.statLabel}>Confirmed guests</p>
					<p className={styles.statValue}>{count.format(confirmed)}</p>
				</div>
				<div className={styles.stat}>
					<p className={styles.statLabel}>Checked in</p>
					<p className={styles.statValue}>
						{count.format(checkedIn)}
						<span className={styles.statOf}>of {count.format(confirmed)}</span>
					</p>
				</div>
			</section>

			{certificates.length === 0 ? (
				<section className={styles.emptyCard} aria-labelledby="cert-empty">
					<h3 className={styles.emptyTitle} id="cert-empty">
						Send your guests a certificate
					</h3>
					<p className={styles.emptyBody}>
						Upload your own design, made in Canva, Figma or anything else, and
						place each guest's name on it. Make one for everyone who came, and
						others for winners or volunteers.
					</p>
					<button
						type="button"
						className={styles.primary}
						onClick={() => setNaming({ mode: "new" })}
					>
						<PlusIcon />
						New certificate
					</button>
				</section>
			) : (
				<div className={styles.columns}>
					<section className={styles.list} aria-labelledby="cert-list-title">
						<header className={styles.listHead}>
							<h3 className={styles.listTitle} id="cert-list-title">
								Your certificates
							</h3>
							<button
								type="button"
								className={styles.newButton}
								onClick={() => {
									if (!held()) setNaming({ mode: "new" });
								}}
							>
								<PlusIcon />
								New certificate
							</button>
						</header>
						<ul className={styles.items}>
							{certificates.map((c) => (
								<li key={c.id}>
									<button
										type="button"
										className={styles.item}
										aria-current={c.id === open?.id || undefined}
										onClick={() => choose(c.id)}
									>
										<span className={styles.itemTop}>
											<span className={styles.itemName}>{c.name}</span>
											<span
												className={styles.chip}
												data-state={stateOf(c).state}
											>
												{stateOf(c).label}
											</span>
										</span>
										<span className={styles.itemMeta}>
											{c.sending.firstSentAt
												? `Sent to ${count.format(c.sending.stats.issued)} ${c.sending.stats.issued === 1 ? "guest" : "guests"}`
												: c.count === 1
													? "1 guest gets it"
													: `${count.format(c.count)} guests get it`}
											{c.design.image ? "" : ". No design yet"}
										</span>
									</button>
								</li>
							))}
						</ul>
						{notice ? (
							<p className={styles.notice} role="status">
								{notice}
							</p>
						) : null}
					</section>

					{open ? (
						<section className={styles.detail} aria-labelledby="cert-open">
							<header className={styles.detailHead}>
								<h3 className={styles.detailTitle} id="cert-open">
									{open.name}
								</h3>
								<div className={styles.detailActions}>
									<IconButton
										look="quiet"
										label={`Rename ${open.name}`}
										tip="Rename"
										onClick={() =>
											setNaming({
												mode: "rename",
												id: open.id,
												name: open.name,
											})
										}
									>
										<EditIcon />
									</IconButton>
									{open.sending.firstSentAt ? null : (
										<IconButton
											look="quiet"
											danger
											label={`Delete ${open.name}`}
											tip="Delete"
											tipAlign="end"
											onClick={() => setRemoving(open)}
										>
											<TrashIcon />
										</IconButton>
									)}
								</div>
							</header>
							<div className={styles.section}>
								<div className={styles.sectionHead}>
									<h4 className={styles.sectionTitle}>Design</h4>
									{open.design.image ? (
										<Link
											className={styles.secondary}
											href={designHref(open.id)}
										>
											<EditIcon />
											Edit design
										</Link>
									) : null}
								</div>
								{open.design.image ? (
									<div className={styles.preview}>
										<div className={styles.sheetFrame}>
											<CertificateSheet
												className={styles.sheet}
												design={open.design}
												values={values}
												mediaBase={mediaBase}
												label={`${open.name}, shown with a sample guest`}
											/>
										</div>
										<p className={styles.note}>Shown with a sample guest.</p>
									</div>
								) : (
									<Link className={styles.upload} href={designHref(open.id)}>
										<UploadIcon />
										<span className={styles.uploadTitle}>
											Upload your certificate design
										</span>
										<span className={styles.uploadBody}>
											Make it in Canva, Figma or anything else, with blank space
											where each guest's name goes. A JPG, PNG or WebP under 4
											MB; 2480 px or wider prints sharp.
										</span>
									</Link>
								)}
							</div>
							<div className={styles.section}>
								<h4 className={styles.sectionTitle}>Who gets it</h4>
								<WhoGetsIt
									key={open.id}
									eventId={eventId}
									certificateId={open.id}
									saved={open.rules}
									confirmed={confirmed}
									tickets={tickets}
									questions={questions}
									picked={picked}
									initial={
										sample?.id === open.id
											? { count: sample.count, guests: sample.guests }
											: null
									}
									onDirty={onDirty}
								/>
							</div>
							<div className={styles.section}>
								<h4 className={styles.sectionTitle}>Sending</h4>
								<SendingPanel
									key={open.id}
									eventId={eventId}
									certificateId={open.id}
									certificateName={open.name}
									hasDesign={open.design.image !== null}
									rulesDirty={rulesDirty}
									matching={open.count}
									published={published}
									over={over}
									timeZone={timeZone}
									sending={open.sending}
									initial={issues && openId === open.id ? issues : null}
								/>
							</div>
						</section>
					) : null}
				</div>
			)}

			{naming ? (
				<NamePopup
					key={naming.mode === "new" ? "new" : naming.id}
					title={
						naming.mode === "new" ? "New certificate" : "Rename certificate"
					}
					action={naming.mode === "new" ? "Create" : "Rename"}
					initial={naming.mode === "new" ? "" : naming.name}
					onClose={() => setNaming(null)}
					onSubmit={async (name) => {
						const result =
							naming.mode === "new"
								? await createCertificate(eventId, name)
								: await renameCertificate(eventId, naming.id, name);
						if (!result.ok) return result.message;
						setNaming(null);
						if (naming.mode === "new") router.push(designHref(result.id));
						else router.refresh();
						return null;
					}}
				/>
			) : null}

			{removing ? (
				<DeletePopup
					name={removing.name}
					onClose={() => setRemoving(null)}
					onConfirm={async () => {
						const result = await deleteCertificate(eventId, removing.id);
						if (!result.ok) return result.message;
						setRemoving(null);
						setChosen(null);
						// A navigation, not a refresh: the popup that started this is
						// gone, and a refresh begun from it was dropped.
						router.replace(here, { scroll: false });
						return null;
					}}
				/>
			) : null}
		</div>
	);
}

function NamePopup({
	title,
	action,
	initial,
	onClose,
	onSubmit,
}: {
	title: string;
	action: string;
	initial: string;
	onClose: () => void;
	onSubmit: (name: string) => Promise<string | null>;
}) {
	const id = useId();
	const [name, setName] = useState(initial);
	const [error, setError] = useState<string | null>(null);
	const [pending, start] = useTransition();
	const field = useRef<HTMLInputElement>(null);
	// The dialog takes focus when it opens (showModal), after this field
	// mounts; the name is what the popup is for, so it goes there next.
	useEffect(() => {
		const frame = requestAnimationFrame(() => field.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, []);
	return (
		<Popup open onClose={onClose} title={title}>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					setError(null);
					start(async () => setError(await onSubmit(name)));
				}}
			>
				<div className={dialog.field}>
					<label className={dialog.label} htmlFor={`${id}name`}>
						Name
					</label>
					<input
						ref={field}
						id={`${id}name`}
						className={dialog.input}
						value={name}
						maxLength={CERT_NAME_MAX}
						autoComplete="off"
						placeholder="Participation"
						aria-describedby={`${id}help${error ? ` ${id}err` : ""}`}
						aria-invalid={error ? true : undefined}
						onChange={(e) => setName(e.target.value)}
					/>
					<p className={styles.note} id={`${id}help`}>
						Shown in the email's subject.
					</p>
					{error ? (
						<p className={dialog.error} id={`${id}err`} role="alert">
							{error}
						</p>
					) : null}
				</div>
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
						disabled={pending}
						aria-busy={pending || undefined}
					>
						{pending ? "Saving…" : action}
					</button>
				</div>
			</form>
		</Popup>
	);
}

function DeletePopup({
	name,
	onClose,
	onConfirm,
}: {
	name: string;
	onClose: () => void;
	onConfirm: () => Promise<string | null>;
}) {
	const [error, setError] = useState<string | null>(null);
	const [pending, start] = useTransition();
	return (
		<Popup open onClose={onClose} title={`Delete ${name}?`}>
			<p className={dialog.lead}>
				Its design and everything placed on it go too. Nothing has been sent, so
				no guest loses a certificate.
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
					className={`${dialog.secondary} ${dialog.discard}`}
					disabled={pending}
					aria-busy={pending || undefined}
					onClick={() => start(async () => setError(await onConfirm()))}
				>
					{pending ? "Deleting…" : "Delete certificate"}
				</button>
			</div>
		</Popup>
	);
}
