"use client";

import {
	type Booking,
	feeFor,
	formatRupees,
	type PassDesign,
	type PassValues,
	type PresentationInput,
	PER_BOOKING_DEFAULT,
	passImageUrl,
	renderPass,
	SAMPLE_CODE,
	TEAM_MAX_DEFAULT,
	TEAM_MIN_DEFAULT,
	TICKET_DESCRIPTION_MAX,
	TICKET_NAME_MAX,
	rupeesToMinor,
	type TicketField,
	type TicketInput,
	ticketStatus,
} from "@makemyevent/core";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	useTransition,
} from "react";
import { CloseIcon, EditIcon, PlusIcon, TrashIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import {
	isBackdropClick,
	ownClose,
	useModalDialog,
} from "@/components/ui/use-modal-dialog";
import { SaveBar, type SaveMessage } from "@/components/ui/save-bar";
import { useDraft } from "@/components/ui/use-draft";
import { PAGE_PASS_FONTS } from "@/lib/pass-fonts";
import dialog from "../../create-event.module.css";
import { Popup } from "../../popup";
import { useUnsavedChanges } from "../unsaved-changes";
import {
	createTicket,
	deleteTicket,
	requirePhoneQuestion,
	saveTicket,
	setTicketClosed,
	reorderTickets,
} from "./actions";
import type { InviteMail } from "@/lib/invite-mail";
import { type InviteRow, InvitesPanel } from "./invites-panel";
import {
	type EditorField,
	type FieldHelpers,
	LabelFields,
	RegularPriceRow,
	type TicketQuestion,
	WhoSeesIt,
} from "./presentation-fields";
import { SortableTicket, SortableTickets } from "./sortable-tickets";
import { SwitchRow } from "./switch-row";

export type { TicketQuestion };
import styles from "./tickets.module.css";

export type TicketRow = {
	id: string;
	name: string;
	description: string;
	capacity: number | null;
	booking: Booking;
	maxPerPerson: number | null;
	teamMin: number | null;
	teamMax: number | null;
	inviteOnly: boolean;
	waitlist: boolean;
	/** "Waitlist on": after this many, everyone waits; null, only when full. */
	waitlistAfter: number | null;
	/** Offers made at once (Automatic), or by the team from Guests. */
	waitlistAuto: boolean;
	offerHours: number;
	/** Registering is an application, accepted or rejected in Guests. */
	needsApproval: boolean;
	closed: boolean;
	multiDay: boolean;
	transferable: boolean;
	registered: number;
	waiting: number;
	/** The days it admits; empty for every day. */
	days: string[];
	/** Its pass design, or the default. */
	design: PassDesign;
	/** In paise, as text; "0" is free. */
	priceMinor: string;
	/** Paid: the guest pays the fee on top, or the organizer absorbs it. */
	feeOnGuest: boolean;
	/** When it can be registered for, as datetime-local on the event's
	 * clock; "" for none (the event's registration window). */
	availableFrom: string;
	availableUntil: string;
	/** Left off the event page outside those dates. */
	hideUnavailable: boolean;
	/** Where now falls against those dates, worked out on the server. */
	availability: "before" | "after" | null;
	/** Its share links, access codes and email invitations still on. */
	invites: InviteRow[];
	/** How it is presented: "" for no label or category. */
	label: string;
	labelTone: number | null;
	category: string;
	/** In paise, as text; null for none. */
	regularPriceMinor: string | null;
	/** Listed once this ticket is sold out or closed. */
	showAfterTicketId: string | null;
	/** Listed for these answers to one question. */
	showIf: PresentationInput["showIf"];
	/** The event page showing only this ticket. */
	link: string;
};

/** The editor's whole ticket: its settings, and how it is presented. */
type EditorInput = TicketInput & { presentation: PresentationInput };

/** What selling a paid ticket needs, known to the page. */
export type Payments = {
	/** The form has a required phone question every guest sees. */
	phoneReady: boolean;
	/** If not, an optional one every guest sees, to make required. */
	optionalPhone: { id: string; label: string } | null;
	/** Form builder, to add one. */
	formHref: string;
};

/** Paise as the price field shows it: "500", "499.50". */
function priceText(minor: string): string {
	const paise = BigInt(minor);
	if (paise === 0n) return "";
	const fraction = paise % 100n;
	return fraction === 0n
		? (paise / 100n).toString()
		: `${paise / 100n}.${fraction.toString().padStart(2, "0")}`;
}

/** What every pass preview shares: the event's words, a sample guest, and where each ticket's design editor is. */
export type PassDetails = {
	values: Omit<PassValues, "ticket_name" | "answers">;
	/** The Tickets section's address; a ticket's editor is under it. */
	designHref: string;
	/** Where the media bucket serves files from: an own design's picture. */
	mediaBase: string;
};

const count = new Intl.NumberFormat("en-IN");

/** The five data colours, then the rest (design-spec.md), biggest first. */
const SERIES = [
	"var(--series-1)",
	"var(--series-2)",
	"var(--series-3)",
	"var(--series-4)",
	"var(--series-5)",
];
const seriesColour = (rank: number) => SERIES[rank] ?? "var(--series-rest)";

/** "Thu, 10 Dec" for a day chip. */
function dayLabel(day: string): string {
	const [y, m, d] = day.split("-").map(Number);
	return new Intl.DateTimeFormat("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
		timeZone: "UTC",
	}).format(new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, d ?? 1)));
}

function inputOf(t: TicketRow): EditorInput {
	return {
		name: t.name,
		description: t.description,
		capped: t.capacity !== null,
		capacity: t.capacity === null ? "" : String(t.capacity),
		booking: t.booking,
		limitPerPerson: t.maxPerPerson !== null,
		maxPerPerson: t.maxPerPerson === null ? "" : String(t.maxPerPerson),
		teamMin: t.teamMin === null ? "" : String(t.teamMin),
		teamMax: t.teamMax === null ? "" : String(t.teamMax),
		inviteOnly: t.inviteOnly,
		multiDay: t.multiDay,
		days: t.days,
		transferable: t.transferable,
		waitlist: t.waitlist,
		waitlistAfterOn: t.waitlistAfter !== null,
		waitlistAfter: t.waitlistAfter === null ? "" : String(t.waitlistAfter),
		waitlistAuto: t.waitlistAuto,
		offerHours: String(t.offerHours),
		paid: t.priceMinor !== "0",
		price: priceText(t.priceMinor),
		feeOnGuest: t.feeOnGuest,
		scheduled: t.availableFrom !== "" || t.availableUntil !== "",
		availableFrom: t.availableFrom,
		availableUntil: t.availableUntil,
		hideUnavailable: t.hideUnavailable,
		needsApproval: t.needsApproval,
		presentation: {
			label: t.label,
			labelTone: t.labelTone,
			category: t.category,
			regularOn: t.regularPriceMinor !== null,
			regularPrice:
				t.regularPriceMinor === null ? "" : priceText(t.regularPriceMinor),
			showAfterTicketId: t.showAfterTicketId,
			showIf: t.showIf,
		},
	};
}

const sameInput = (a: EditorInput, b: EditorInput) =>
	JSON.stringify(a) === JSON.stringify(b);

const STATUS_LABEL = {
	on_sale: "On sale",
	sold_out: "Sold out",
	closed: "Closed",
	before: "Scheduled",
	after: "Ended",
} as const;

/** This page's address with the open ticket set, or taken out. */
function addressWith(ticket: string | null): string {
	const url = new URL(window.location.href);
	if (ticket) url.searchParams.set("ticket", ticket);
	else url.searchParams.delete("ticket");
	return url.pathname + url.search + url.hash;
}

/**
 * The Tickets section: the places at a glance, every ticket, and the one
 * chosen open beside them to edit.
 *
 *   [ Registered 12 of 250 ▬▬ | Checked in 3 today | Tickets 2 1 on sale ]
 *   ┌ Your tickets  [+ New] ┐ ┌ General · On sale       [Close sales] ┐
 *   │ General        On sale│ │ ┌ pass preview ────────────┊ QR ┐     │
 *   │ 12 of 50          24% │ │ └──────────────────────────┊────┘     │
 *   │ ▬▬▬▬───────────────── │ │ Name, what it includes                │
 *   └───────────────────────┘ │ ┌ Rules: one switch a row ──────────┐ │
 *                             └────────────────────────────────────────┘
 */
export function TicketsView({
	eventId,
	eventCapacity,
	eventDays,
	timeZone,
	checkedIn,
	checkedInToday,
	capacityHref,
	payments,
	pass,
	tickets: savedTickets,
	questions,
	inviteMail,
	coupons,
}: {
	eventId: string;
	eventCapacity: number | null;
	eventDays: string[];
	/** The event's IANA zone, which a ticket's dates are typed in. */
	timeZone: string | null;
	checkedIn: number;
	checkedInToday: boolean;
	capacityHref: string;
	payments: Payments;
	pass: PassDetails;
	tickets: TicketRow[];
	/** The questions a ticket can be shown by. */
	questions: TicketQuestion[];
	/** The weekly invite email limit; null when it couldn't be read. */
	inviteMail: InviteMail | null;
	/** The discount codes card, under the tickets. */
	coupons?: ReactNode;
}) {
	const router = useRouter();
	// A new order shown at once, while it saves; the next refresh brings
	// the saved one and drops this.
	const [order, setOrder] = useState<string[] | null>(null);
	// A sale switch flipped, shown at once until the refresh brings it back.
	const [sale, setSale] = useState<Record<string, boolean>>({});
	const [orderOf, setOrderOf] = useState(savedTickets);
	if (orderOf !== savedTickets) {
		setOrderOf(savedTickets);
		setOrder(null);
		setSale({});
	}
	const ordered = order
		? order.flatMap((id) => savedTickets.filter((t) => t.id === id))
		: savedTickets;
	const tickets = ordered.map((t) =>
		t.id in sale ? { ...t, closed: sale[t.id] === true } : t,
	);
	const [notice, setNotice] = useState<string | null>(null);
	// The notice that is news, not a warning ("Order saved."): any other
	// notice set later shows as a warning.
	const [noticeOk, setNoticeOk] = useState<string | null>(null);
	const [creating, startCreate] = useTransition();
	const dirtyRef = useRef(false);
	// The ticket open in the side panel is in the address (?ticket=), so Back
	// closes it and a link can open one. Opening here pushes a history entry,
	// so closing goes back to where it was.
	const params = useSearchParams();
	const openId = params.get("ticket");
	const pushed = useRef(false);
	const lastOpen = useRef<string | null>(null);
	// Back pressed with unsaved edits: the panel stays on that ticket (and
	// the effect below puts it back in the address and asks), rather than
	// dropping the edits with it.
	const panelId = openId ?? (dirtyRef.current ? lastOpen.current : null);
	// Close as the editor would: with unsaved edits it asks first.
	const closeRequest = useRef<(() => void) | null>(null);
	// A ticket just added, still on its way in the next refresh.
	const arriving = useRef<string | null>(null);

	const registered = tickets.reduce((sum, t) => sum + t.registered, 0);
	const event = { capacity: eventCapacity, registered };
	// Ticket limits sit inside the event's, and may add up to more: the
	// event's limit still stops everyone. Said when it happens.
	const ownLimits = tickets.reduce((sum, t) => sum + (t.capacity ?? 0), 0);
	const overlap = eventCapacity !== null && ownLimits > eventCapacity;
	const eventLeft =
		eventCapacity === null ? null : Math.max(0, eventCapacity - registered);
	const statuses = tickets.map((t): keyof typeof STATUS_LABEL =>
		t.closed
			? "closed"
			: (t.availability ??
				ticketStatus(
					{
						closedAt: null,
						capacity: t.capacity,
						registered: t.registered,
					},
					event,
				)),
	);
	const selected = panelId
		? (tickets.find((t) => t.id === panelId) ?? null)
		: null;
	const panelRef = useModalDialog(selected !== null);

	// A ticket that isn't there (deleted here or elsewhere, or an old link)
	// closes the panel. One just added is waited for until the list has it.
	useEffect(() => {
		if (!openId || tickets.some((t) => t.id === openId)) {
			if (openId === arriving.current) arriving.current = null;
			return;
		}
		if (openId !== arriving.current) {
			pushed.current = false;
			window.history.replaceState(null, "", addressWith(null));
		}
	}, [tickets, openId]);

	// Held open after Back (see panelId): back in the address, then ask.
	useEffect(() => {
		if (panelId && !openId) {
			window.history.pushState(null, "", addressWith(panelId));
			pushed.current = true;
			closeRequest.current?.();
		}
		lastOpen.current = panelId;
	}, [panelId, openId]);

	function open(id: string) {
		if (id === openId) return;
		setNotice(null);
		window.history.pushState(null, "", addressWith(id));
		pushed.current = true;
	}

	function close() {
		dirtyRef.current = false;
		lastOpen.current = null;
		if (pushed.current) {
			pushed.current = false;
			window.history.back();
		} else window.history.replaceState(null, "", addressWith(null));
	}

	function requestClose() {
		if (closeRequest.current) closeRequest.current();
		else close();
	}

	/** The sale switch on a ticket's row: closes or reopens it at once. */
	function setSelling(id: string, name: string, selling: boolean) {
		setSale((now) => ({ ...now, [id]: !selling }));
		setNotice(null);
		void setTicketClosed(eventId, id, !selling).then((result) => {
			if (!result.ok) {
				setSale(({ [id]: _, ...rest }) => rest);
				setNotice(result.message);
				return;
			}
			const text = selling
				? `${name} is on sale again.`
				: `Sales closed for ${name}.`;
			setNotice(text);
			setNoticeOk(text);
			router.refresh();
		});
	}

	function create() {
		if (dirtyRef.current) {
			setNotice(
				`Save or discard the changes to ${selected?.name ?? "this ticket"} first.`,
			);
			return;
		}
		startCreate(async () => {
			const result = await createTicket(eventId);
			if (!result.ok) {
				setNotice(result.message);
				return;
			}
			setNotice(null);
			arriving.current = result.id;
			open(result.id);
			router.refresh();
		});
	}

	// Each ticket's data colour: biggest seller first, ties in list order.
	const rank = new Map(
		[...tickets]
			.map((t, i) => ({ id: t.id, registered: t.registered, i }))
			.sort((a, b) => b.registered - a.registered || a.i - b.i)
			.map((t, r) => [t.id, r]),
	);

	const onSale = statuses.filter((s) => s === "on_sale").length;
	const soldOut = statuses.filter((s) => s === "sold_out").length;
	const closed = statuses.filter((s) => s === "closed").length;

	return (
		<div className={styles.page}>
			<section className={styles.summary} aria-label="Tickets at a glance">
				<div className={styles.stat}>
					<div className={styles.statTop}>
						<p className={styles.statLabel}>Registered</p>
						<Link className={styles.statLink} href={capacityHref}>
							Change limit
						</Link>
					</div>
					<p className={styles.statValue}>
						{count.format(registered)}
						<span className={styles.statOf}>
							{eventCapacity === null
								? "no limit"
								: `of ${count.format(eventCapacity)}`}
						</span>
					</p>
					{eventCapacity !== null ? (
						// The count above says it in words; the bar only shows it.
						<div className={styles.meter} aria-hidden="true">
							<span
								style={{
									width: `${Math.min(100, (registered / eventCapacity) * 100)}%`,
								}}
							/>
						</div>
					) : null}
				</div>
				<div className={styles.stat}>
					<p className={styles.statLabel}>Checked in</p>
					<p className={styles.statValue}>
						{count.format(checkedIn)}
						<span className={styles.statOf}>
							{checkedInToday ? "today" : "so far"}
						</span>
					</p>
				</div>
				<div className={styles.stat}>
					<p className={styles.statLabel}>Tickets</p>
					<p className={styles.statValue}>
						{tickets.length}
						<span className={styles.statOf}>
							{[
								onSale ? `${onSale} on sale` : null,
								soldOut ? `${soldOut} sold out` : null,
								closed ? `${closed} closed` : null,
							]
								.filter(Boolean)
								.join(", ")}
						</span>
					</p>
				</div>
			</section>

			<div className={styles.columns}>
				<section className={styles.list} aria-labelledby="ticket-list-title">
					<header className={styles.listHead}>
						<h3 className={styles.listTitle} id="ticket-list-title">
							Your tickets
						</h3>
						<button
							type="button"
							className={styles.newButton}
							onClick={create}
							disabled={creating}
							aria-busy={creating || undefined}
						>
							<PlusIcon />
							{creating ? "Adding…" : "New ticket"}
						</button>
					</header>
					{overlap && eventCapacity !== null ? (
						<p className={styles.listHint}>
							Ticket limits add up to {count.format(ownLimits)}. The event stops
							at {count.format(eventCapacity)}.
						</p>
					) : null}
					<p
						className={styles.notice}
						data-ok={(notice !== null && notice === noticeOk) || undefined}
						role="status"
					>
						{notice}
					</p>
					<SortableTickets
						items={tickets}
						onMove={(ids) => {
							const before = order;
							setOrder(ids);
							setNotice(null);
							void reorderTickets(eventId, ids).then((result) => {
								if (result.ok) {
									setNotice("Order saved.");
									setNoticeOk("Order saved.");
									router.refresh();
								} else {
									setOrder(before);
									setNotice(result.message);
									setNoticeOk(null);
								}
							});
						}}
					>
						<ul className={styles.items}>
							{tickets.map((ticket, i) => {
								const status = statuses[i] ?? "on_sale";
								// Its own places, else the event's it shares; none, no bar.
								const limit = ticket.capacity ?? eventCapacity;
								const share =
									limit === null || limit === 0
										? null
										: Math.min(1, ticket.registered / limit);
								return (
									<SortableTicket
										key={ticket.id}
										id={ticket.id}
										name={ticket.name}
										disabled={tickets.length < 2}
									>
										<div className={styles.itemWrap}>
											{/* One line: name and tags, sales, state. On a
											    phone it folds to two. */}
											<button
												type="button"
												className={styles.item}
												aria-current={ticket.id === selected?.id || undefined}
												onClick={() => open(ticket.id)}
											>
												<span className={styles.itemMain}>
													<span className={styles.itemName}>{ticket.name}</span>
													<span className={styles.tags}>
														<span className={styles.tag}>
															{ticket.priceMinor === "0"
																? "Free"
																: formatRupees(BigInt(ticket.priceMinor))}
														</span>
														{ticket.inviteOnly ? (
															<span className={styles.tag}>Invite only</span>
														) : null}
														{ticket.waitlist ? (
															<span className={styles.tag}>Waiting list</span>
														) : null}
														{ticket.needsApproval ? (
															<span className={styles.tag}>Needs approval</span>
														) : null}
														{bookingTag(ticket) ? (
															<span className={styles.tag}>
																{bookingTag(ticket)}
															</span>
														) : null}
													</span>
												</span>
												<span className={styles.itemSales}>
													<span className={styles.itemMeta}>
														{count.format(ticket.registered)}
														{ticket.capacity !== null
															? ` / ${count.format(ticket.capacity)}`
															: limit !== null
																? ` / ${count.format(limit)} shared`
																: " registered"}
													</span>
													{share !== null ? (
														// The count says it in words; the bar only shows it.
														<span className={styles.itemBar} aria-hidden="true">
															<span
																style={{
																	width: `${share * 100}%`,
																	background: seriesColour(
																		rank.get(ticket.id) ?? 0,
																	),
																}}
															/>
														</span>
													) : null}
													{ticket.capacity !== null &&
													eventLeft !== null &&
													status === "on_sale" &&
													ticket.capacity - ticket.registered > eventLeft ? (
														// Its own limit has more room than the event has left.
														<span className={styles.itemNote}>
															{count.format(eventLeft)} left at the event
														</span>
													) : null}
													{ticket.waiting > 0 ? (
														<span className={styles.itemNote}>
															{count.format(ticket.waiting)} waiting
														</span>
													) : null}
												</span>
												<span className={styles.chip} data-status={status}>
													{STATUS_LABEL[status]}
												</span>
											</button>
											{/* Beside the row’s button, not inside it: a switch
											    can’t sit in a button. On means on sale. */}
											<button
												type="button"
												role="switch"
												aria-checked={!ticket.closed}
												aria-label={`Sell ${ticket.name}`}
												className={`${styles.switch} ${styles.saleSwitch}`}
												onClick={() =>
													setSelling(ticket.id, ticket.name, ticket.closed)
												}
											>
												<span className={styles.switchThumb} />
											</button>
										</div>
									</SortableTicket>
								);
							})}
						</ul>
					</SortableTickets>
				</section>
			</div>

			{/* The open ticket, in a panel at the side: a modal <dialog>, so
			    focus stays in it and the list behind waits. Escape, a press
			    outside or Close all ask first when there are unsaved edits. */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: the press outside is a pointer shortcut; Escape and the Close button are the keyboard’s */}
			<dialog
				ref={panelRef}
				className={styles.panel}
				aria-label={selected ? `Edit ${selected.name}` : "Edit ticket"}
				onCancel={(event) => {
					event.preventDefault();
					requestClose();
				}}
				onClose={ownClose(() => {
					if (panelId) close();
				})}
				onClick={(event) => {
					if (isBackdropClick(event)) requestClose();
				}}
			>
				{selected ? (
					<TicketEditor
						key={selected.id}
						eventId={eventId}
						ticket={selected}
						status={statuses[tickets.indexOf(selected)] ?? "on_sale"}
						eventCapacity={eventCapacity}
						eventDays={eventDays}
						timeZone={timeZone}
						pass={pass}
						payments={payments}
						inviteMail={inviteMail}
						others={tickets.filter((t) => t.id !== selected.id)}
						questions={questions}
						onDirty={(dirty) => {
							dirtyRef.current = dirty;
							if (!dirty) setNotice(null);
						}}
						onDeleted={() => {
							close();
							router.refresh();
						}}
						onClose={close}
						closeRequest={closeRequest}
					/>
				) : null}
			</dialog>
			{coupons}
		</div>
	);
}

function TicketEditor({
	eventId,
	ticket,
	status,
	eventCapacity,
	eventDays,
	timeZone,
	pass,
	payments,
	inviteMail,
	others,
	questions,
	onDirty,
	onDeleted,
	onClose,
	closeRequest,
}: {
	eventId: string;
	ticket: TicketRow;
	status: keyof typeof STATUS_LABEL;
	eventCapacity: number | null;
	eventDays: string[];
	timeZone: string | null;
	pass: PassDetails;
	payments: Payments;
	inviteMail: InviteMail | null;
	/** The event's other tickets: what this one may wait for. */
	others: TicketRow[];
	questions: TicketQuestion[];
	onDirty: (dirty: boolean) => void;
	onDeleted: () => void;
	/** Closes the panel, edits or not. */
	onClose: () => void;
	/** Set to this editor's close, which asks first when there are edits. */
	closeRequest: React.MutableRefObject<(() => void) | null>;
}) {
	const id = useId();
	const router = useRouter();
	// One object per version of the ticket from the server: a new one on
	// every render would make the draft take it again, render after render.
	const server = useMemo(() => inputOf(ticket), [ticket]);
	const { saved, setSaved, draft, setDraft, dirty } = useDraft(
		server,
		sameInput,
	);
	const [error, setError] = useState<{
		field: EditorField | null;
		message: string;
	} | null>(null);
	const [message, setMessage] = useState<SaveMessage>({
		tone: "plain",
		text: "",
	});
	const [pending, startTransition] = useTransition();
	const [closing, startClosing] = useTransition();
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const [deleting, startDelete] = useTransition();

	// Told when it changes, not on every render.
	const tell = useRef(onDirty);
	tell.current = onDirty;
	useEffect(() => tell.current(dirty), [dirty]);

	const set = (next: Partial<EditorInput>) => {
		setDraft((current) => ({ ...current, ...next }));
		setError(null);
		setMessage({ tone: "plain", text: "" });
	};
	const setPresentation = (next: Partial<PresentationInput>) => {
		setDraft((current) => ({
			...current,
			presentation: { ...current.presentation, ...next },
		}));
		setError(null);
		setMessage({ tone: "plain", text: "" });
	};

	async function save(): Promise<boolean> {
		const result = await saveTicket(eventId, ticket.id, draft);
		if (!result.ok) {
			setError({ field: result.field, message: result.message });
			setMessage({ tone: "error", text: result.message });
			requestAnimationFrame(() =>
				document
					.querySelector<HTMLElement>(
						`[data-editor="${id}"] [aria-invalid="true"]`,
					)
					?.focus(),
			);
			return false;
		}
		setSaved(draft);
		setError(null);
		setMessage({ tone: "saved" });
		router.refresh();
		return true;
	}
	useUnsavedChanges(dirty, save);

	// Closing with unsaved edits: Save changes, Discard, or Keep editing.
	const [askClose, setAskClose] = useState(false);
	const [closingSave, startClosingSave] = useTransition();
	useEffect(() => {
		closeRequest.current = () => (dirty ? setAskClose(true) : onClose());
		return () => {
			closeRequest.current = null;
		};
	});

	const invalid = (field: EditorField) =>
		error?.field === field ? true : undefined;
	const fieldError = (field: EditorField) =>
		error?.field === field ? (
			<p className={styles.fieldError} id={`${id}${field}e`}>
				{error.message}
			</p>
		) : null;
	const describe = (field: EditorField, hint?: string) =>
		[error?.field === field ? `${id}${field}e` : "", hint ?? ""]
			.filter(Boolean)
			.join(" ") || undefined;
	const helpers: FieldHelpers = { invalid, describe, fieldError };
	const categories = [
		...new Set(others.map((t) => t.category).filter((c) => c !== "")),
	];
	const questionInUse =
		others.find((t) => t.showIf !== null)?.showIf?.fieldId ?? null;

	const multiDayEvent = eventDays.length > 1;
	const placeLimit = eventCapacity;

	return (
		<div className={styles.editor} data-editor={id}>
			<header className={styles.editorHead}>
				<div className={styles.editorTitleRow}>
					<h3 className={styles.editorTitle}>{saved.name || "Untitled"}</h3>
					<span className={styles.chip} data-status={status}>
						{STATUS_LABEL[status]}
					</span>
				</div>
				<button
					type="button"
					className={styles.headAction}
					disabled={closing}
					aria-busy={closing || undefined}
					onClick={() =>
						startClosing(async () => {
							const result = await setTicketClosed(
								eventId,
								ticket.id,
								!ticket.closed,
							);
							if (!result.ok)
								setMessage({ tone: "error", text: result.message });
							else router.refresh();
						})
					}
				>
					{ticket.closed ? "Reopen sales" : "Close sales"}
				</button>
				<IconButton
					label="Close"
					look="quiet"
					tipSide="below"
					tipAlign="end"
					onClick={() => closeRequest.current?.()}
				>
					<CloseIcon />
				</IconButton>
			</header>

			<TicketPass
				name={draft.name.trim() || "Untitled"}
				design={ticket.design}
				pass={pass}
				href={`${pass.designHref}/${ticket.id}/design`}
			/>

			<div className={styles.group}>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}name`}>
						Name
					</label>
					<input
						id={`${id}name`}
						className={styles.input}
						value={draft.name}
						maxLength={TICKET_NAME_MAX}
						autoComplete="off"
						onChange={(e) => set({ name: e.target.value })}
						aria-invalid={invalid("name")}
						aria-describedby={describe("name")}
					/>
					{fieldError("name")}
				</div>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}desc`}>
						What it includes
						<span className={styles.optional}> (optional)</span>
					</label>
					<textarea
						id={`${id}desc`}
						className={`${styles.input} ${styles.textarea}`}
						rows={3}
						value={draft.description}
						maxLength={TICKET_DESCRIPTION_MAX}
						placeholder="Sessions, workshops and lunch"
						onChange={(e) => set({ description: e.target.value })}
						aria-invalid={invalid("description")}
						aria-describedby={describe("description", `${id}descCount`)}
					/>
					<p className={styles.hint} id={`${id}descCount`}>
						{draft.description.length} of {TICKET_DESCRIPTION_MAX}
					</p>
					{fieldError("description")}
				</div>
				<LabelFields
					id={id}
					presentation={draft.presentation}
					set={setPresentation}
					categories={categories}
					helpers={helpers}
				/>
			</div>

			<div className={styles.group}>
				<fieldset className={styles.rules}>
					<legend className={styles.srOnly}>Rules</legend>
					<SwitchRow
						label="Paid"
						hint={draft.paid ? undefined : "free"}
						description={
							draft.paid
								? "Guests pay for this ticket at registration."
								: "Off: this ticket is free."
						}
						checked={draft.paid}
						onChange={(paid) =>
							set({
								paid,
								// A free ticket has no price to cross out.
								...(paid
									? {}
									: {
											presentation: { ...draft.presentation, regularOn: false },
										}),
							})
						}
					>
						{draft.paid ? (
							<PaidFields
								id={id}
								eventId={eventId}
								price={draft.price}
								feeOnGuest={draft.feeOnGuest}
								payments={payments}
								invalid={invalid("price")}
								describedBy={describe("price")}
								error={fieldError("price")}
								onPrice={(price) => set({ price })}
								onFeeOnGuest={(feeOnGuest) => set({ feeOnGuest })}
							/>
						) : null}
						{draft.paid ? (
							<div className={styles.subRules}>
								<RegularPriceRow
									id={id}
									price={draft.price}
									presentation={draft.presentation}
									set={setPresentation}
									helpers={helpers}
								/>
							</div>
						) : null}
					</SwitchRow>
					<SwitchRow
						label="Limit places"
						hint={
							placeLimit === null
								? undefined
								: `max: ${count.format(placeLimit)}`
						}
						description={
							draft.capped
								? "Its own places, counted inside the event’s."
								: placeLimit === null
									? "Off: as many as register."
									: `Off: shares the event’s ${count.format(placeLimit)} places with the other tickets.`
						}
						checked={draft.capped}
						onChange={(capped) => set({ capped })}
					>
						{draft.capped ? (
							<NumberField
								id={`${id}cap`}
								label="Places"
								value={draft.capacity}
								invalid={invalid("capacity")}
								describedBy={describe("capacity")}
								onChange={(capacity) => set({ capacity })}
							/>
						) : null}
						{fieldError("capacity")}
					</SwitchRow>
					<BookingRow
						id={id}
						draft={draft}
						set={set}
						invalid={invalid}
						describe={describe}
						fieldError={fieldError}
					/>
					<ApprovalRow
						id={id}
						draft={draft}
						set={set}
						invalid={invalid}
						describe={describe}
						fieldError={fieldError}
					/>
					<SwitchRow
						label="Waitlist"
						hint={
							draft.needsApproval
								? "off with approval"
								: draft.waitlistAfterOn
									? "after a number"
									: "when full"
						}
						description={
							draft.needsApproval
								? "Off while Needs approval is on: applications wait for you instead."
								: draft.waitlist
									? "New guests join a waiting list instead of being turned away. While anyone is waiting, a freed place goes to them first."
									: "Off: when it’s full, guests are turned away."
						}
						checked={draft.waitlist}
						disabled={draft.needsApproval}
						onChange={(waitlist) => set({ waitlist })}
					>
						{draft.waitlist ? (
							<WaitlistRows
								id={id}
								draft={draft}
								set={set}
								invalid={invalid}
								describe={describe}
								fieldError={fieldError}
							/>
						) : null}
					</SwitchRow>
					<SwitchRow
						label="Invite only"
						hint="code or invite"
						description="Only people you invite, or who have its access code, can register for it. It isn’t shown on the event page to anyone else."
						checked={draft.inviteOnly}
						onChange={(inviteOnly) => set({ inviteOnly })}
					>
						{draft.inviteOnly ? (
							ticket.inviteOnly ? (
								<InvitesPanel
									eventId={eventId}
									ticketId={ticket.id}
									invites={ticket.invites}
									inviteMail={inviteMail}
								/>
							) : (
								<p className={styles.hint}>
									Save to make share links, access codes and email invitations.
								</p>
							)
						) : null}
					</SwitchRow>
					<SwitchRow
						label="Schedule"
						hint="available dates"
						description={
							draft.scheduled
								? `Guests can register for it only between these dates${timeZone ? `, ${timeZone} time` : ""}. Blank: from when registration opens, or until it closes.`
								: "Off: available whenever registration is open."
						}
						checked={draft.scheduled}
						onChange={(scheduled) => set({ scheduled })}
					>
						{draft.scheduled ? (
							<>
								<div className={styles.subRows}>
									<WhenField
										id={`${id}from`}
										label="Available from"
										value={draft.availableFrom}
										max={draft.availableUntil}
										invalid={invalid("availableFrom")}
										describedBy={describe("availableFrom")}
										onChange={(availableFrom) => set({ availableFrom })}
									/>
									{fieldError("availableFrom")}
									<WhenField
										id={`${id}until`}
										label="Available until"
										value={draft.availableUntil}
										min={draft.availableFrom}
										invalid={invalid("availableUntil")}
										describedBy={describe("availableUntil")}
										onChange={(availableUntil) => set({ availableUntil })}
									/>
									{fieldError("availableUntil")}
								</div>
								<div className={styles.subRules}>
									<SwitchRow
										label="Hide outside these dates"
										description={
											draft.hideUnavailable
												? "On: it isn’t shown on the event page before or after these dates."
												: "Off: the event page shows when it becomes available, and that it’s no longer available after."
										}
										checked={draft.hideUnavailable}
										onChange={(hideUnavailable) => set({ hideUnavailable })}
									/>
								</div>
							</>
						) : null}
					</SwitchRow>
					<SwitchRow
						label="Transfers"
						hint="old pass voided"
						description="Guests can pass their ticket to someone else. Their old pass stops working."
						checked={draft.transferable}
						onChange={(transferable) => set({ transferable })}
					/>
					{multiDayEvent ? (
						<SwitchRow
							label="Every day"
							hint="check in daily"
							description="On: they check in on each day. Off: they check in once, on any one day."
							checked={draft.multiDay}
							onChange={(multiDay) => set({ multiDay })}
						>
							{draft.multiDay ? (
								<fieldset
									className={styles.days}
									aria-describedby={describe("days", `${id}daysh`)}
								>
									<legend className={styles.label}>Days it admits</legend>
									<div className={styles.dayChips}>
										{eventDays.map((day) => {
											const on =
												draft.days.length === 0 || draft.days.includes(day);
											return (
												<label key={day} className={styles.dayChip}>
													<input
														type="checkbox"
														checked={on}
														onChange={(e) => {
															const current =
																draft.days.length === 0
																	? [...eventDays]
																	: draft.days;
															const next = e.target.checked
																? [...current, day]
																: current.filter((d) => d !== day);
															set({
																days:
																	next.length === eventDays.length
																		? []
																		: next.sort(),
															});
														}}
													/>
													{dayLabel(day)}
												</label>
											);
										})}
									</div>
									<p className={styles.hint} id={`${id}daysh`}>
										{draft.days.length === 0
											? "Every day of the event."
											: `${draft.days.length} of ${eventDays.length} days.`}
									</p>
									{fieldError("days")}
								</fieldset>
							) : null}
						</SwitchRow>
					) : null}
				</fieldset>
			</div>

			<div className={styles.group}>
				<WhoSeesIt
					id={id}
					ticket={{ inviteOnly: ticket.inviteOnly, link: ticket.link }}
					presentation={draft.presentation}
					set={setPresentation}
					others={others.map((t) => ({ id: t.id, name: t.name }))}
					questions={questions}
					questionInUse={questionInUse}
					formHref={payments.formHref}
					helpers={helpers}
				/>
			</div>

			<footer className={styles.editorFoot}>
				<button
					type="button"
					className={styles.deleteButton}
					onClick={() => {
						setDeleteError(null);
						setConfirmDelete(true);
					}}
				>
					<TrashIcon /> Delete ticket
				</button>
			</footer>

			{/* Only with something to save or say, as on the Event Page: an
			    empty bar would sit under the editor as a blank outline. */}
			{dirty || message.tone !== "plain" || message.text ? (
				<SaveBar
					className={styles.saveBar}
					message={message}
					dirty={dirty}
					pending={pending}
					onDiscard={() => {
						setDraft(saved);
						setError(null);
						setMessage({ tone: "plain", text: "" });
					}}
					onSave={() => startTransition(async () => void (await save()))}
				/>
			) : null}

			<Popup
				open={askClose}
				onClose={() => setAskClose(false)}
				title="Save your changes?"
			>
				<p className={dialog.lead}>
					“{saved.name || "This ticket"}” has changes that are not saved yet.
					Save them before you close it, or discard them.
				</p>
				<div className={dialog.actions}>
					<button
						type="button"
						className={dialog.secondary}
						disabled={closingSave}
						onClick={() => setAskClose(false)}
					>
						Keep editing
					</button>
					<button
						type="button"
						className={`${dialog.secondary} ${dialog.discard}`}
						disabled={closingSave}
						onClick={() => {
							setAskClose(false);
							setDraft(saved);
							onClose();
						}}
					>
						Discard
					</button>
					<button
						type="button"
						className={dialog.primary}
						disabled={closingSave}
						aria-busy={closingSave || undefined}
						onClick={() =>
							startClosingSave(async () => {
								const ok = await save();
								setAskClose(false);
								// Saved: close. Not saved: stay, so the editor can show
								// what is wrong.
								if (ok) onClose();
							})
						}
					>
						{closingSave ? "Saving…" : "Save changes"}
					</button>
				</div>
			</Popup>

			<Popup
				open={confirmDelete}
				onClose={() => setConfirmDelete(false)}
				title="Delete this ticket?"
			>
				<p className={dialog.lead}>
					“{saved.name}” is deleted for good. A ticket guests hold can’t be
					deleted: close its sales instead.
				</p>
				{deleteError ? (
					<p className={styles.fieldError} role="alert">
						{deleteError}
					</p>
				) : null}
				<div className={dialog.actions}>
					<button
						type="button"
						className={dialog.secondary}
						onClick={() => setConfirmDelete(false)}
						disabled={deleting}
					>
						Cancel
					</button>
					<button
						type="button"
						className={`${dialog.secondary} ${dialog.discard}`}
						disabled={deleting}
						aria-busy={deleting || undefined}
						onClick={() =>
							startDelete(async () => {
								const result = await deleteTicket(eventId, ticket.id);
								if (!result.ok) {
									setDeleteError(result.message);
									return;
								}
								setConfirmDelete(false);
								onDeleted();
							})
						}
					>
						{deleting ? "Deleting…" : "Delete ticket"}
					</button>
				</div>
			</Popup>
		</div>
	);
}

/** The list's word for how a ticket is booked, or null for one at a time. */
function bookingTag(t: TicketRow): string | null {
	if (t.booking === "group")
		return t.maxPerPerson === null
			? "Groups"
			: `Groups up to ${t.maxPerPerson}`;
	if (t.booking === "team" && t.teamMax !== null)
		return t.teamMin === t.teamMax
			? `Teams of ${t.teamMax}`
			: `Teams of ${t.teamMin ?? 1}–${t.teamMax}`;
	return null;
}

const BOOKING_CHOICES: readonly { value: Booking; label: string }[] = [
	{ value: "one", label: "One" },
	{ value: "group", label: "Group" },
	{ value: "team", label: "Team" },
];

/**
 * How the ticket is booked, as Devfolio and Unstop separate a team from a
 * bulk buy:
 *
 *   Booking                       [ One | Group | Team ]
 *   One:   one place a booking
 *   Group: one buyer books several; every pass to them (a concert)
 *          Limit per booking  ( )   Most per booking [10]
 *   Team:  a named team, each member with their own pass (a hackathon)
 *          Smallest team [2]   Largest team [4]
 */
/**
 * Needs approval: registering is an application, accepted or rejected in
 * Guests (Luma's "Require approval"). Paid, the accepted guest is sent a link
 * to pay within the hours set here, as a place offered from a waiting list.
 * Turning it on makes the booking One and the waitlist off, which it needs.
 */
function ApprovalRow({
	id,
	draft,
	set,
	invalid,
	describe,
	fieldError,
}: {
	id: string;
	draft: TicketInput;
	set: (next: Partial<TicketInput>) => void;
	invalid: (field: TicketField) => true | undefined;
	describe: (field: TicketField, hint?: string) => string | undefined;
	fieldError: (field: TicketField) => React.ReactNode;
}) {
	return (
		<SwitchRow
			label="Needs approval"
			hint="you accept each"
			description={
				draft.needsApproval
					? "Guests apply, and you accept or reject each one in Guests. No pass is sent, and nothing is paid, until you accept."
					: "Off: guests get their pass as soon as they register."
			}
			checked={draft.needsApproval}
			onChange={(needsApproval) =>
				set({
					needsApproval,
					...(needsApproval ? { booking: "one", waitlist: false } : {}),
				})
			}
		>
			{draft.needsApproval ? (
				<div className={styles.subRows}>
					<p className={styles.rowDescription}>
						Guests apply on the event page and are told you’ll review it.
						Applications don’t take places: you can accept until the ticket is
						full.{" "}
						{draft.paid
							? "Accepted guests are emailed a link to pay. Their place is held while they pay; not paid in time, it’s freed."
							: "Accepted guests are emailed their pass."}{" "}
						When you reject, you can give a reason and let them change their
						answers and apply again.
					</p>
					{draft.paid ? (
						<NumberField
							id={`${id}payHours`}
							label="Time to pay (hours)"
							value={draft.offerHours}
							invalid={invalid("offerHours")}
							describedBy={describe("offerHours")}
							onChange={(offerHours) => set({ offerHours })}
						/>
					) : null}
					{fieldError("offerHours")}
				</div>
			) : null}
			{fieldError("needsApproval")}
		</SwitchRow>
	);
}

function BookingRow({
	id,
	draft,
	set,
	invalid,
	describe,
	fieldError,
}: {
	id: string;
	draft: TicketInput;
	set: (next: Partial<TicketInput>) => void;
	invalid: (field: TicketField) => true | undefined;
	describe: (field: TicketField, hint?: string) => string | undefined;
	fieldError: (field: TicketField) => React.ReactNode;
}) {
	const labelId = useId();
	const descriptionId = useId();
	const description = draft.needsApproval
		? "One place a booking while Needs approval is on: each application is one person’s."
		: draft.booking === "group"
			? "One buyer books several places; every pass goes to them."
			: draft.booking === "team"
				? "Each member gets their own pass by email. No waiting list."
				: null;
	const choose = (booking: Booking) =>
		set({
			booking,
			...(booking === "team" && !draft.teamMax
				? {
						teamMin: String(TEAM_MIN_DEFAULT),
						teamMax: String(TEAM_MAX_DEFAULT),
					}
				: {}),
		});
	return (
		<div className={styles.row}>
			<div className={styles.rowHead}>
				<p className={styles.rowLabel} id={labelId}>
					Booking
				</p>
				<div
					className={styles.choices}
					role="radiogroup"
					aria-labelledby={labelId}
					aria-describedby={description ? descriptionId : undefined}
				>
					{BOOKING_CHOICES.map((choice) => (
						<label key={choice.value} className={styles.choice}>
							<input
								type="radio"
								name={`${id}booking`}
								className={styles.srOnly}
								checked={draft.booking === choice.value}
								disabled={draft.needsApproval && choice.value !== "one"}
								onChange={() => choose(choice.value)}
							/>
							{choice.label}
						</label>
					))}
				</div>
			</div>
			{description ? (
				<p className={styles.rowDescription} id={descriptionId}>
					{description}
				</p>
			) : null}
			{draft.booking === "group" ? (
				<div className={styles.subRows}>
					<SwitchRow
						label="Limit per booking"
						hint={draft.limitPerPerson ? undefined : "off: up to 50"}
						description={
							draft.limitPerPerson
								? "No more than this many in one booking."
								: "Off: up to the places left, at most 50 in one booking."
						}
						checked={draft.limitPerPerson}
						onChange={(limitPerPerson) =>
							set({
								limitPerPerson,
								...(limitPerPerson && !draft.maxPerPerson
									? { maxPerPerson: String(PER_BOOKING_DEFAULT) }
									: {}),
							})
						}
					>
						{draft.limitPerPerson ? (
							<NumberField
								id={`${id}per`}
								label="Most per booking"
								value={draft.maxPerPerson}
								invalid={invalid("maxPerPerson")}
								describedBy={describe("maxPerPerson")}
								onChange={(maxPerPerson) => set({ maxPerPerson })}
							/>
						) : null}
					</SwitchRow>
					{fieldError("maxPerPerson")}
				</div>
			) : null}
			{draft.booking === "team" ? (
				<div className={styles.subRows}>
					<NumberField
						id={`${id}teamMin`}
						label="Smallest team"
						value={draft.teamMin}
						invalid={invalid("teamMin")}
						describedBy={describe("teamMin")}
						onChange={(teamMin) => set({ teamMin })}
					/>
					{fieldError("teamMin")}
					<NumberField
						id={`${id}teamMax`}
						label="Largest team"
						value={draft.teamMax}
						invalid={invalid("teamMax")}
						describedBy={describe("teamMax")}
						onChange={(teamMax) => set({ teamMax })}
					/>
					{fieldError("teamMax")}
					<p className={styles.hint}>
						The leader counts as one. Priced per member.
					</p>
				</div>
			) : null}
		</div>
	);
}

const OFFER_CHOICES: readonly { value: boolean; label: string }[] = [
	{ value: true, label: "Automatic" },
	{ value: false, label: "Manual" },
];

/**
 * The waiting list's settings, as Humanitix's and MakeMyPass's:
 *
 *   Offers        (Automatic) (Manual)
 *   Offer held for            [24] hours
 *   Waitlist on                    (○)   after a number of registrations
 *     After this many            [40]
 */
function WaitlistRows({
	id,
	draft,
	set,
	invalid,
	describe,
	fieldError,
}: {
	id: string;
	draft: TicketInput;
	set: (next: Partial<TicketInput>) => void;
	invalid: (field: TicketField) => true | undefined;
	describe: (field: TicketField, hint?: string) => string | undefined;
	fieldError: (field: TicketField) => React.ReactNode;
}) {
	const labelId = useId();
	const descriptionId = useId();
	return (
		<>
			<div className={styles.subRows}>
				<div className={styles.rowHead}>
					<p className={styles.rowLabel} id={labelId}>
						Offers
					</p>
					<div
						className={styles.choices}
						role="radiogroup"
						aria-labelledby={labelId}
						aria-describedby={descriptionId}
					>
						{OFFER_CHOICES.map((choice) => (
							<label key={choice.label} className={styles.choice}>
								<input
									type="radio"
									name={`${id}offers`}
									className={styles.srOnly}
									checked={draft.waitlistAuto === choice.value}
									onChange={() => set({ waitlistAuto: choice.value })}
								/>
								{choice.label}
							</label>
						))}
					</div>
				</div>
				<p className={styles.rowDescription} id={descriptionId}>
					{draft.waitlistAuto
						? "When a place frees up, the next person waiting is emailed an offer and the place is held for them."
						: "You choose who to offer a place to, from Guests. They’re emailed, and the place is held for them."}{" "}
					Not claimed in time, it goes to the next person.
				</p>
				<NumberField
					id={`${id}offerHours`}
					label="Offer held for (hours)"
					value={draft.offerHours}
					invalid={invalid("offerHours")}
					describedBy={describe("offerHours")}
					onChange={(offerHours) => set({ offerHours })}
				/>
				{fieldError("offerHours")}
			</div>
			<div className={styles.subRules}>
				<SwitchRow
					label="Waitlist on"
					hint="after a number"
					description={
						draft.waitlistAfterOn
							? "After this many registrations, everyone joins the waiting list, even with places left."
							: "Off: guests join the waiting list only when it’s full."
					}
					checked={draft.waitlistAfterOn}
					onChange={(waitlistAfterOn) => set({ waitlistAfterOn })}
				>
					{draft.waitlistAfterOn ? (
						<NumberField
							id={`${id}waitlistAfter`}
							label="After this many"
							value={draft.waitlistAfter}
							invalid={invalid("waitlistAfter")}
							describedBy={describe("waitlistAfter")}
							onChange={(waitlistAfter) => set({ waitlistAfter })}
						/>
					) : null}
				</SwitchRow>
				{fieldError("waitlistAfter")}
			</div>
		</>
	);
}

/**
 * The pass as a guest will see it, in its saved design, its name following
 * the draft. The code is a fixed sample: a real pass carries a signed
 * token, never shown here.
 */
function TicketPass({
	name,
	design,
	pass,
	href,
}: {
	name: string;
	design: PassDesign;
	pass: PassDetails;
	href: string;
}) {
	const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
	const svg = renderPass({
		design,
		values: { ...pass.values, ticket_name: name, answers: {} },
		code: SAMPLE_CODE,
		fonts: PAGE_PASS_FONTS,
		uid,
		title: `The ${name} pass, with a sample guest and code`,
		image: passImageUrl(design, pass.mediaBase),
	});
	return (
		<section className={styles.passBlock} aria-label="Ticket design">
			<div className={styles.passHead}>
				<div>
					<p className={styles.passTitle}>Ticket design</p>
				</div>
				<Link className={styles.passEdit} href={href}>
					<EditIcon />
					Edit design
				</Link>
			</div>
			<div
				className={styles.pass}
				// Drawn by renderPass: every word escaped, the artwork ours.
				// biome-ignore lint/security/noDangerouslySetInnerHtml: see above
				dangerouslySetInnerHTML={{ __html: svg }}
			/>
		</section>
	);
}

/** A date and time under its switch, on the event's clock. */
function WhenField({
	id,
	label,
	value,
	min,
	max,
	invalid,
	describedBy,
	onChange,
}: {
	id: string;
	label: string;
	value: string;
	min?: string;
	max?: string;
	invalid: true | undefined;
	describedBy: string | undefined;
	onChange: (value: string) => void;
}) {
	return (
		<div className={styles.numberRow}>
			<label className={styles.numberLabel} htmlFor={id}>
				{label}
			</label>
			<input
				id={id}
				type="datetime-local"
				className={`${styles.input} ${styles.when}`}
				value={value}
				min={min || undefined}
				max={max || undefined}
				onChange={(e) => onChange(e.target.value)}
				aria-invalid={invalid}
				aria-describedby={describedBy}
			/>
		</div>
	);
}

function NumberField({
	id,
	label,
	value,
	hint,
	hintId,
	invalid,
	describedBy,
	onChange,
}: {
	id: string;
	label: string;
	value: string;
	hint?: string | undefined;
	hintId?: string;
	invalid: true | undefined;
	describedBy: string | undefined;
	onChange: (value: string) => void;
}) {
	return (
		<div className={styles.numberRow}>
			<label className={styles.numberLabel} htmlFor={id}>
				{label}
			</label>
			<input
				id={id}
				className={`${styles.input} ${styles.number}`}
				inputMode="numeric"
				autoComplete="off"
				value={value}
				maxLength={9}
				onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, ""))}
				aria-invalid={invalid}
				aria-describedby={describedBy}
			/>
			{hint ? (
				<p className={styles.hint} id={hintId}>
					{hint}
				</p>
			) : null}
		</div>
	);
}

/**
 * Under Paid: the price, then two choices. Collect GST is not built yet.
 * Include platform fee: on, the guest pays it on top; off, it comes out of
 * the organizer's share. Its two parts and what each side ends up with
 * follow the price as it is typed (packages/core feeFor; the database works
 * the same sums out when a guest checks out, and those are the ones
 * charged).
 *
 *   Price (₹)                                   [   500 ]
 *   Collect GST  Soon                                 ( )
 *   Include platform fee                              (•)
 *     Gateway fee (2.36%)                         ₹11.80
 *     Platform fee (0.64% + ₹3)                    ₹6.20
 *     Guest pays                                    ₹518
 *     You receive                                   ₹500
 */
function PaidFields({
	id,
	eventId,
	price,
	feeOnGuest,
	payments,
	invalid,
	describedBy,
	error,
	onPrice,
	onFeeOnGuest,
}: {
	id: string;
	eventId: string;
	price: string;
	feeOnGuest: boolean;
	payments: Payments;
	invalid: true | undefined;
	describedBy: string | undefined;
	error: React.ReactNode;
	onPrice: (price: string) => void;
	onFeeOnGuest: (value: boolean) => void;
}) {
	const typed = rupeesToMinor(price);
	const fee =
		typed !== null && typed >= 1_000n
			? feeFor(typed, feeOnGuest ? "guest" : "organizer")
			: null;
	const shown = (minor: bigint | undefined) =>
		minor === undefined ? "–" : formatRupees(minor);
	return (
		<div className={styles.paid}>
			<div className={styles.numberRow}>
				<label className={styles.numberLabel} htmlFor={`${id}price`}>
					Price (₹)
				</label>
				<input
					id={`${id}price`}
					className={`${styles.input} ${styles.number}`}
					inputMode="decimal"
					autoComplete="off"
					placeholder="500"
					value={price}
					maxLength={12}
					onChange={(e) => onPrice(e.target.value.replace(/[^\d.,]/g, ""))}
					aria-invalid={invalid}
					aria-describedby={[describedBy, `${id}priceHint`]
						.filter(Boolean)
						.join(" ")}
				/>
				<p className={styles.hint} id={`${id}priceHint`}>
					₹10 or more.
				</p>
			</div>
			{error}
			{payments.phoneReady ? null : (
				<PhoneNeeded eventId={eventId} payments={payments} />
			)}
			<div className={styles.subRules}>
				<SwitchRow
					label="Collect GST"
					description="Adding your own GST to the ticket price is coming soon."
					checked={false}
					soon
					onChange={() => {}}
				/>
				<SwitchRow
					label="Include platform fee"
					description={
						feeOnGuest
							? "On: guests pay the platform fee on top of the price."
							: "Off: the platform fee comes out of what you receive."
					}
					checked={feeOnGuest}
					onChange={onFeeOnGuest}
				>
					<dl className={styles.feeLines} aria-live="polite">
						<div className={styles.feeLine}>
							<dt>Gateway fee (2.36%)</dt>
							<dd>{shown(fee?.gateway)}</dd>
						</div>
						<div className={styles.feeLine}>
							<dt>Platform fee (0.64% + ₹3)</dt>
							<dd>{shown(fee?.platform)}</dd>
						</div>
						<div className={`${styles.feeLine} ${styles.feeTotal}`}>
							<dt>Guest pays</dt>
							<dd>{shown(fee?.total)}</dd>
						</div>
						<div className={`${styles.feeLine} ${styles.feeTotal}`}>
							<dt>You receive</dt>
							<dd>{shown(fee?.organizerShare)}</dd>
						</div>
					</dl>
				</SwitchRow>
			</div>
		</div>
	);
}

/**
 * Why a paid ticket can't be sold yet, and the fix. Most forms already ask
 * for a phone number, only not as required: one click makes it so, rather
 * than a second phone question.
 */
function PhoneNeeded({
	eventId,
	payments,
}: {
	eventId: string;
	payments: Payments;
}) {
	const router = useRouter();
	const [pending, startTransition] = useTransition();
	const [error, setError] = useState<string | null>(null);
	const field = payments.optionalPhone;

	if (!field)
		return (
			<p className={styles.hint}>
				Guests need to give a mobile number to pay.{" "}
				<Link className={styles.inlineLink} href={payments.formHref}>
					Add a required phone question
				</Link>{" "}
				that every guest sees, then save this ticket.
			</p>
		);
	return (
		<div className={styles.phoneNeeded}>
			<p className={styles.hint}>
				Guests need to give a mobile number to pay. Your form asks “
				{field.label}”, but it’s optional.
			</p>
			<button
				type="button"
				className={styles.secondary}
				disabled={pending}
				aria-busy={pending || undefined}
				onClick={() =>
					startTransition(async () => {
						setError(null);
						const result = await requirePhoneQuestion(eventId, field.id);
						if (result.ok) router.refresh();
						else setError(result.message);
					})
				}
			>
				{pending ? "Making it required…" : `Make “${field.label}” required`}
			</button>
			{error ? (
				<p className={styles.fieldError} role="alert">
					{error}
				</p>
			) : null}
		</div>
	);
}
