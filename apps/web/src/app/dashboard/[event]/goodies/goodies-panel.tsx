"use client";

import {
	GOODIE_EACH_MAX,
	GOODIE_NAME_MAX,
	type GoodieForm,
	goodieAmount,
} from "@makemyevent/core";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import {
	DownloadIcon,
	MoreIcon,
	PeopleIcon,
	PlusIcon,
	UndoIcon,
} from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { PickMenu } from "@/components/ui/pick-menu";
import ui from "@/components/ui/ui.module.css";
import {
	deleteGoodie,
	type GoodieResult,
	goodieHandouts,
	type HandoutRow,
	saveGoodie,
	setGoodieRetired,
	undoHandout,
} from "./actions";
import styles from "./goodies.module.css";

export type GoodieTicket = { id: string; name: string };

/** One item, as the Goodies section lists it. */
export type GoodieRow = {
	id: string;
	name: string;
	eachCount: number;
	stock: number | null;
	eachDay: boolean;
	allTickets: boolean;
	ticketIds: string[];
	retired: boolean;
	/** Units handed out and not taken back. */
	given: number;
	/** Hand-outs: guests, or guest-days for an each-day item. */
	people: number;
};

const BLANK: GoodieForm = {
	name: "",
	eachCount: "1",
	stock: "",
	eachDay: false,
	allTickets: true,
	ticketIds: [],
};

function formOf(g: GoodieRow): GoodieForm {
	return {
		name: g.name,
		eachCount: String(g.eachCount),
		stock: g.stock === null ? "" : String(g.stock),
		eachDay: g.eachDay,
		allTickets: g.allTickets,
		ticketIds: g.ticketIds,
	};
}

const count = (n: number) => n.toLocaleString("en-IN");

function metaText(g: GoodieRow, tickets: GoodieTicket[]): string {
	const names = g.allTickets
		? "All tickets"
		: tickets
				.filter((t) => g.ticketIds.includes(t.id))
				.map((t) => t.name)
				.join(", ") || "No tickets";
	const who =
		g.people === 0
			? "No one yet"
			: g.people === 1
				? "1 guest"
				: `${count(g.people)} ${g.eachDay ? "hand-outs" : "guests"}`;
	return [
		`${g.eachCount} each${g.eachDay ? ", every day" : ""}`,
		names,
		who,
	].join(" · ");
}

/**
 * Goodies: each item with what's gone and what's left, and "Who got it".
 *
 *   T-shirt                                      120 of 300 given  [👥] [⋯]
 *   ███████░░░░░░░░░
 *   1 each · All tickets · 120 guests      (⋯: Edit, Take off scanner, Delete)
 */
export function GoodiesPanel({
	eventId,
	exportHref,
	scanHref,
	timeZone,
	multiDay,
	tickets,
	goodies,
}: {
	eventId: string;
	exportHref: string;
	scanHref: string;
	timeZone: string | null;
	multiDay: boolean;
	tickets: GoodieTicket[];
	goodies: GoodieRow[];
}) {
	const id = useId();
	const router = useRouter();
	const [editing, setEditing] = useState<"new" | string | null>(null);
	const [open, setOpen] = useState<string | null>(null);
	const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string }>({
		tone: "ok",
		text: "",
	});
	const [pending, start] = useTransition();

	function after(result: GoodieResult, done?: () => void) {
		if (!result.ok) {
			setStatus({ tone: "error", text: result.message });
			return;
		}
		start(() => {
			done?.();
			setStatus({ tone: "ok", text: result.message ?? "Saved." });
			router.refresh();
		});
	}

	const anyGiven = goodies.some((g) => g.people > 0);

	return (
		<section className={styles.card} aria-labelledby={`${id}h`}>
			<header className={styles.head}>
				<div className={styles.titleRow}>
					<h3 className={styles.title} id={`${id}h`}>
						Goodies
					</h3>
					<p className={styles.lede}>
						Staff hand these out at <a href={scanHref}>Scan QR</a>, after
						check-in
					</p>
				</div>
				<div className={styles.tools}>
					{anyGiven ? (
						<a
							className={ui.iconButton}
							href={exportHref}
							download
							aria-label="Download who got what as CSV"
						>
							<DownloadIcon />
							<span className={ui.tip} aria-hidden="true">
								Download CSV
							</span>
						</a>
					) : null}
					{editing === null ? (
						<button
							type="button"
							className={styles.secondary}
							onClick={() => {
								setEditing("new");
								setStatus({ tone: "ok", text: "" });
							}}
						>
							<PlusIcon /> Add item
						</button>
					) : null}
				</div>
			</header>

			{goodies.length === 0 && editing === null ? (
				<p className={styles.empty}>
					Nothing to hand out yet. Add a T-shirt, a kit or a meal coupon, and
					staff can give it when they scan a checked-in guest.
				</p>
			) : null}

			{goodies.length > 0 ? (
				<ul className={styles.list}>
					{goodies.map((g) =>
						editing === g.id ? (
							<li key={g.id}>
								<GoodieEditor
									eventId={eventId}
									goodieId={g.id}
									initial={formOf(g)}
									multiDay={multiDay}
									busy={pending}
									tickets={tickets}
									onDone={(result) => {
										if (result.ok) after(result, () => setEditing(null));
									}}
									onCancel={() => setEditing(null)}
								/>
							</li>
						) : (
							<li key={g.id} className={styles.item} data-retired={g.retired}>
								<div className={styles.row}>
									<div className={styles.rowMain}>
										<p className={styles.rowTop}>
											<span className={styles.name}>{g.name}</span>
											{g.retired ? (
												<span className={styles.state}>Off the scanner</span>
											) : null}
										</p>
										<p className={styles.meta}>{metaText(g, tickets)}</p>
									</div>
									<p className={styles.amount}>
										<span>
											<strong>{count(g.given)}</strong>
											{g.stock === null
												? " given"
												: ` of ${count(g.stock)} given`}
										</span>
										{g.stock !== null ? (
											<span className={styles.left}>
												{g.given >= g.stock
													? "None left"
													: `${count(g.stock - g.given)} left`}
											</span>
										) : null}
									</p>
									<div className={styles.actions}>
										<IconButton
											label={`Who got ${g.name}`}
											tip="Who got it"
											aria-expanded={open === g.id}
											aria-controls={`${id}who${g.id}`}
											disabled={g.people === 0 && open !== g.id}
											onClick={() => setOpen(open === g.id ? null : g.id)}
										>
											<PeopleIcon />
										</IconButton>
										<PickMenu
											className={ui.iconButton}
											chevron={false}
											srLabel={`More for ${g.name}:`}
											busy={pending}
											disabled={editing !== null}
											groups={[
												{
													options: [
														{ value: "edit", label: "Edit" },
														{
															value: "retire",
															label: g.retired
																? "Put back on the scanner"
																: "Take off the scanner",
														},
														...(g.people > 0
															? []
															: [{ value: "delete", label: "Delete" }]),
													],
												},
											]}
											onPick={(action) => {
												if (action === "edit") {
													setEditing(g.id);
													setStatus({ tone: "ok", text: "" });
												} else if (action === "retire") {
													start(async () =>
														after(
															await setGoodieRetired(eventId, g.id, !g.retired),
														),
													);
												} else if (action === "delete") {
													start(async () =>
														after(await deleteGoodie(eventId, g.id)),
													);
												}
											}}
										>
											<MoreIcon />
											<span className={styles.srOnly}>Actions</span>
										</PickMenu>
									</div>
								</div>
								{g.stock !== null ? (
									<span
										className={styles.meter}
										// The count beside it says the same in words.
										aria-hidden="true"
									>
										<span
											className={styles.meterFill}
											style={{
												inlineSize: `${Math.min(100, (g.given / g.stock) * 100)}%`,
											}}
										/>
									</span>
								) : null}
								{open === g.id ? (
									<WhoGotIt
										id={`${id}who${g.id}`}
										eventId={eventId}
										goodie={g}
										timeZone={timeZone}
										onChanged={(result) => after(result)}
									/>
								) : null}
							</li>
						),
					)}
				</ul>
			) : null}

			{editing === "new" ? (
				<GoodieEditor
					eventId={eventId}
					goodieId={null}
					initial={BLANK}
					multiDay={multiDay}
					busy={pending}
					tickets={tickets}
					onDone={(result) => {
						if (result.ok) after(result, () => setEditing(null));
					}}
					onCancel={() => setEditing(null)}
				/>
			) : null}

			<p
				className={status.tone === "error" ? styles.error : styles.status}
				role={status.tone === "error" ? "alert" : "status"}
			>
				{status.text}
			</p>
		</section>
	);
}

function whenText(iso: string, timeZone: string | null): string {
	return new Intl.DateTimeFormat("en-IN", {
		timeZone: timeZone ?? "UTC",
		day: "numeric",
		month: "short",
		hour: "numeric",
		minute: "2-digit",
	}).format(new Date(iso));
}

function dayText(day: string): string {
	return new Intl.DateTimeFormat("en-IN", {
		timeZone: "UTC",
		weekday: "short",
		day: "numeric",
		month: "short",
	}).format(new Date(`${day}T00:00:00Z`));
}

/** Who got an item, newest first, read when opened. */
function WhoGotIt({
	id,
	eventId,
	goodie,
	timeZone,
	onChanged,
}: {
	id: string;
	eventId: string;
	goodie: GoodieRow;
	timeZone: string | null;
	onChanged: (result: GoodieResult) => void;
}) {
	const [state, setState] = useState<
		| { kind: "loading" }
		| { kind: "error" }
		| { kind: "ready"; rows: HandoutRow[]; more: boolean }
	>({ kind: "loading" });
	const [busy, start] = useTransition();
	// Read on opening, and again when its counts change after an undo.
	const goodieId = goodie.id;
	const changed = `${goodie.given}:${goodie.people}`;
	useEffect(() => {
		let live = true;
		void changed;
		goodieHandouts(eventId, goodieId).then(
			(r) => {
				if (live) setState(r.ok ? { kind: "ready", ...r } : { kind: "error" });
			},
			() => {
				if (live) setState({ kind: "error" });
			},
		);
		return () => {
			live = false;
		};
	}, [eventId, goodieId, changed]);

	return (
		<div className={styles.who} id={id}>
			{state.kind === "loading" ? (
				<p className={styles.meta} role="status">
					Loading who got it…
				</p>
			) : state.kind === "error" ? (
				<p className={styles.error} role="alert">
					Couldn't load the list. Close it and open it again.
				</p>
			) : state.rows.length === 0 ? (
				<p className={styles.meta}>No one has got this yet.</p>
			) : (
				<>
					<ul className={styles.whoList} aria-label={`Who got ${goodie.name}`}>
						{state.rows.map((r) => (
							<li
								key={r.id}
								className={styles.whoRow}
								data-undone={r.undoneAt !== null}
							>
								<div className={styles.rowMain}>
									<p className={styles.whoName}>
										{r.name}
										<span className={styles.muted}>
											{" "}
											{goodieAmount(goodie.name, r.units)}
										</span>
									</p>
									<p className={styles.meta}>
										{[
											r.ticket,
											r.day ? dayText(r.day) : "",
											whenText(r.at, timeZone),
											r.by ? `by ${r.by}` : "",
											r.door ?? "",
											r.undoneAt ? "Taken back" : "",
										]
											.filter(Boolean)
											.join(" · ")}
									</p>
								</div>
								{r.undoneAt === null ? (
									<IconButton
										look="quiet"
										label={`Take back ${goodie.name} from ${r.name}`}
										tip="Take back"
										tipAlign="end"
										disabled={busy}
										onClick={() =>
											start(async () =>
												onChanged(await undoHandout(eventId, r.id)),
											)
										}
									>
										<UndoIcon />
									</IconButton>
								) : null}
							</li>
						))}
					</ul>
					{state.more ? (
						<p className={styles.meta}>
							Showing the latest {state.rows.length}. The CSV has everyone.
						</p>
					) : null}
				</>
			)}
		</div>
	);
}

function GoodieEditor({
	eventId,
	goodieId,
	initial,
	multiDay,
	busy,
	tickets,
	onDone,
	onCancel,
}: {
	eventId: string;
	goodieId: string | null;
	initial: GoodieForm;
	multiDay: boolean;
	busy: boolean;
	tickets: GoodieTicket[];
	onDone: (result: GoodieResult) => void;
	onCancel: () => void;
}) {
	const id = useId();
	const [values, setValues] = useState<GoodieForm>(initial);
	const [problem, setProblem] = useState<{
		field?: string | undefined;
		text: string;
	} | null>(null);
	const [saving, start] = useTransition();
	const pending = saving || busy;
	const set = (next: Partial<GoodieForm>) =>
		setValues((current) => ({ ...current, ...next }));
	const errorFor = (field: string) =>
		problem?.field === field ? `${id}err` : undefined;

	return (
		<form
			className={styles.editor}
			aria-label={goodieId ? `Edit ${initial.name}` : "New item"}
			noValidate
			onSubmit={(e) => {
				e.preventDefault();
				start(async () => {
					const result = await saveGoodie(eventId, goodieId, values);
					if (!result.ok)
						setProblem({ field: result.field, text: result.message });
					onDone(result);
				});
			}}
		>
			<div className={styles.field}>
				<label className={styles.label} htmlFor={`${id}name`}>
					Name
				</label>
				<input
					id={`${id}name`}
					className={styles.input}
					value={values.name}
					maxLength={GOODIE_NAME_MAX}
					placeholder="T-shirt"
					autoComplete="off"
					// biome-ignore lint/a11y/noAutofocus: opened by the person's own click
					autoFocus
					aria-invalid={problem?.field === "name" || undefined}
					aria-describedby={errorFor("name")}
					onChange={(e) => set({ name: e.target.value })}
				/>
			</div>

			<div className={styles.limits}>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}each`}>
						Each guest gets
					</label>
					<input
						id={`${id}each`}
						className={`${styles.input} ${styles.number}`}
						inputMode="numeric"
						autoComplete="off"
						value={values.eachCount}
						maxLength={2}
						aria-invalid={problem?.field === "eachCount" || undefined}
						aria-describedby={[`${id}eachh`, errorFor("eachCount")]
							.filter(Boolean)
							.join(" ")}
						onChange={(e) =>
							set({ eachCount: e.target.value.replace(/[^\d]/g, "") })
						}
					/>
					<p className={styles.hint} id={`${id}eachh`}>
						1 to {GOODIE_EACH_MAX}, given together
					</p>
				</div>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}stock`}>
						How many you have
						<span className={styles.optional}> (optional)</span>
					</label>
					<input
						id={`${id}stock`}
						className={`${styles.input} ${styles.number}`}
						inputMode="numeric"
						autoComplete="off"
						value={values.stock}
						maxLength={6}
						aria-invalid={problem?.field === "stock" || undefined}
						aria-describedby={[`${id}stockh`, errorFor("stock")]
							.filter(Boolean)
							.join(" ")}
						onChange={(e) =>
							set({ stock: e.target.value.replace(/[^\d]/g, "") })
						}
					/>
					<p className={styles.hint} id={`${id}stockh`}>
						Empty for no limit. The scanner stops at zero.
					</p>
				</div>
			</div>

			<fieldset className={styles.field}>
				<legend className={styles.label}>Who gets it</legend>
				<label className={styles.choice}>
					<input
						type="radio"
						name={`${id}scope`}
						checked={values.allTickets}
						onChange={() => set({ allTickets: true })}
					/>
					<span>Every ticket</span>
				</label>
				<label className={styles.choice}>
					<input
						type="radio"
						name={`${id}scope`}
						checked={!values.allTickets}
						onChange={() => set({ allTickets: false })}
					/>
					<span>Only some tickets</span>
				</label>
				{!values.allTickets ? (
					<div
						className={styles.ticketPicks}
						aria-invalid={problem?.field === "ticketIds" || undefined}
					>
						{tickets.map((t) => (
							<label key={t.id} className={styles.choice}>
								<input
									type="checkbox"
									checked={values.ticketIds.includes(t.id)}
									onChange={(e) =>
										set({
											ticketIds: e.target.checked
												? [...values.ticketIds, t.id]
												: values.ticketIds.filter((x) => x !== t.id),
										})
									}
								/>
								<span>{t.name}</span>
							</label>
						))}
					</div>
				) : null}
			</fieldset>

			{multiDay ? (
				<label className={styles.choice}>
					<input
						type="checkbox"
						checked={values.eachDay}
						aria-describedby={`${id}dayh`}
						onChange={(e) => set({ eachDay: e.target.checked })}
					/>
					<span>
						Once each day
						<span className={styles.hint} id={`${id}dayh`}>
							{" "}
							For lunch or a daily coupon. Otherwise once for the whole event.
						</span>
					</span>
				</label>
			) : null}

			{problem ? (
				<p className={styles.fieldError} id={`${id}err`} role="alert">
					{problem.text}
				</p>
			) : null}

			<div className={styles.buttons}>
				<button
					type="submit"
					className={styles.primary}
					disabled={pending}
					aria-busy={pending || undefined}
				>
					{goodieId ? "Save item" : "Add item"}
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
