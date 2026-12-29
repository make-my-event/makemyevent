"use client";

import {
	couponPrice,
	couponTicketProblem,
	couponValueText,
	formatRupees,
	rupeesToMinor,
} from "@makemyevent/core";
import { useRouter } from "next/navigation";
import { CopyIcon, MoreIcon } from "@/components/icons";
import { PickMenu } from "@/components/ui/pick-menu";
import ui from "@/components/ui/ui.module.css";
import { copyText } from "@/components/ui/use-copy";
import { useId, useState, useTransition } from "react";
import {
	type CouponForm,
	type CouponResult,
	deleteCoupon,
	saveCoupon,
	setCouponActive,
} from "./coupon-actions";
import styles from "./coupons.module.css";
import { IconButton } from "@/components/ui/icon-button";

/** A paid ticket a code can be for. */
export type CouponTicket = { id: string; name: string; priceMinor: string };

/** One discount code, as the Tickets section lists it. */
export type CouponRow = {
	id: string;
	code: string;
	kind: "percent" | "amount";
	/** A percentage, or paise, as text. */
	value: string;
	allTickets: boolean;
	ticketIds: string[];
	maxUses: number | null;
	/** Places it holds now: paid and not refunded, or held for a payment. */
	uses: number;
	/** Whether any order has used it: then it keeps its name and can't go. */
	used: boolean;
	/** datetime-local on the event's clock; "" for none. */
	startsAt: string;
	endsAt: string;
	active: boolean;
	/** now, against its dates. */
	timing: "early" | "ended" | null;
	/** The event page with the code filled in. */
	link: string;
};

/** "12 Dec, 10:00" from "2026-12-12T10:00", as written: no zone maths. */
function whenText(local: string): string {
	const [date = "", time = ""] = local.split("T");
	const [y, m, d] = date.split("-").map(Number);
	const day = new Intl.DateTimeFormat("en-GB", {
		day: "numeric",
		month: "short",
		timeZone: "UTC",
	}).format(new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, d ?? 1)));
	return `${day}, ${time}`;
}

function stateOf(c: CouponRow): { text: string; tone: "on" | "off" } {
	if (!c.active) return { text: "Off", tone: "off" };
	if (c.timing === "ended") return { text: "Ended", tone: "off" };
	if (c.maxUses !== null && c.uses >= c.maxUses)
		return { text: "Used up", tone: "off" };
	if (c.timing === "early") return { text: "Scheduled", tone: "off" };
	return { text: "On", tone: "on" };
}

function metaText(c: CouponRow, tickets: CouponTicket[]): string {
	const names = c.allTickets
		? "All paid tickets"
		: tickets
				.filter((t) => c.ticketIds.includes(t.id))
				.map((t) => t.name)
				.join(", ") || "No tickets";
	const uses =
		c.maxUses === null ? `${c.uses} used` : `${c.uses} of ${c.maxUses} used`;
	const dates = [
		c.startsAt && c.timing === "early" ? `Starts ${whenText(c.startsAt)}` : "",
		c.endsAt && c.timing !== "ended" ? `Ends ${whenText(c.endsAt)}` : "",
	].filter(Boolean);
	return [names, uses, ...dates].join(" · ");
}

const BLANK: CouponForm = {
	code: "",
	kind: "percent",
	value: "",
	allTickets: true,
	ticketIds: [],
	maxUses: "",
	startsAt: "",
	endsAt: "",
	active: true,
};

function formOf(c: CouponRow): CouponForm {
	return {
		code: c.code,
		kind: c.kind,
		value:
			c.kind === "percent"
				? c.value
				: formatRupees(BigInt(c.value)).replace(/^₹/, "").replace(/,/g, ""),
		allTickets: c.allTickets,
		ticketIds: c.ticketIds,
		maxUses: c.maxUses === null ? "" : String(c.maxUses),
		startsAt: c.startsAt,
		endsAt: c.endsAt,
		active: c.active,
	};
}

/**
 * Discount codes: a percentage or an amount off paid tickets, for all of
 * them or chosen ones, with an optional most places and dates. Each can be
 * shared as a link that fills it in on the event page.
 *
 *   EARLY20  20% off  On                                  [⧉] [⋯]
 *   All paid tickets · 12 of 50 used           (⋯: Edit, Turn off, Delete)
 *   [New code]
 */
export function CouponsPanel({
	eventId,
	tickets,
	coupons,
}: {
	eventId: string;
	tickets: CouponTicket[];
	coupons: CouponRow[];
}) {
	const id = useId();
	const router = useRouter();
	const [editing, setEditing] = useState<"new" | string | null>(null);
	const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string }>({
		tone: "ok",
		text: "",
	});
	const [pending, start] = useTransition();

	// The list changes and the editor closes in one go, once the fresh list
	// has arrived: never a moment with neither.
	function after(result: CouponResult, done?: () => void) {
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

	async function copy(c: CouponRow) {
		setStatus(
			(await copyText(c.link))
				? { tone: "ok", text: `Link for ${c.code} copied.` }
				: {
						tone: "error",
						text: "Couldn’t copy. Select the link and copy it yourself.",
					},
		);
	}

	const noPaid = tickets.length === 0;

	return (
		<section className={styles.card} aria-labelledby={`${id}h`}>
			<header className={styles.head}>
				<div className={styles.titleRow}>
					<h3 className={styles.title} id={`${id}h`}>
						Discount codes
					</h3>
					<p className={styles.lede}>Money off paid tickets</p>
				</div>
				{editing === null && !noPaid ? (
					<button
						type="button"
						className={styles.secondary}
						onClick={() => {
							setEditing("new");
							setStatus({ tone: "ok", text: "" });
						}}
					>
						New code
					</button>
				) : null}
			</header>

			{noPaid ? (
				<p className={styles.empty}>
					Codes work on paid tickets. Give a ticket a price, and you can make
					one here.
				</p>
			) : coupons.length === 0 && editing === null ? (
				<p className={styles.empty}>
					No codes yet. Make one for early birds, students or a partner.
				</p>
			) : null}

			{coupons.length > 0 ? (
				<ul className={styles.list}>
					{coupons.map((c) =>
						editing === c.id ? (
							<li key={c.id}>
								<CouponEditor
									eventId={eventId}
									couponId={c.id}
									initial={formOf(c)}
									codeLocked={c.used}
									busy={pending}
									tickets={tickets}
									onDone={(result) => {
										if (result.ok) after(result, () => setEditing(null));
									}}
									onCancel={() => setEditing(null)}
								/>
							</li>
						) : (
							<li key={c.id} className={styles.row}>
								<div className={styles.rowMain}>
									<p className={styles.rowTop}>
										<span className={styles.code}>{c.code}</span>
										<span className={styles.value}>
											{couponValueText(c.kind, BigInt(c.value))}
										</span>
										<span className={styles.state} data-tone={stateOf(c).tone}>
											{stateOf(c).text}
										</span>
									</p>
									<p className={styles.meta}>{metaText(c, tickets)}</p>
								</div>
								<div className={styles.actions}>
									<IconButton
										label={`Copy link for ${c.code}`}
										tip="Copy link"
										onClick={() => copy(c)}
									>
										<CopyIcon />
									</IconButton>
									<PickMenu
										className={ui.iconButton}
										chevron={false}
										srLabel={`More for ${c.code}:`}
										busy={pending}
										disabled={editing !== null}
										groups={[
											{
												options: [
													{ value: "edit", label: "Edit" },
													{
														value: "toggle",
														label: c.active ? "Turn off" : "Turn on",
													},
													...(c.used
														? []
														: [{ value: "delete", label: "Delete" }]),
												],
											},
										]}
										onPick={(action) => {
											if (action === "edit") {
												setEditing(c.id);
												setStatus({ tone: "ok", text: "" });
											} else if (action === "toggle") {
												start(async () =>
													after(
														await setCouponActive(eventId, c.id, !c.active),
													),
												);
											} else if (action === "delete") {
												start(async () =>
													after(await deleteCoupon(eventId, c.id)),
												);
											}
										}}
									>
										<MoreIcon />
										<span className={styles.srOnly}>Actions</span>
									</PickMenu>
								</div>
							</li>
						),
					)}
				</ul>
			) : null}

			{editing === "new" ? (
				<CouponEditor
					eventId={eventId}
					couponId={null}
					initial={BLANK}
					codeLocked={false}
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

function CouponEditor({
	eventId,
	couponId,
	initial,
	codeLocked,
	busy,
	tickets,
	onDone,
	onCancel,
}: {
	eventId: string;
	couponId: string | null;
	initial: CouponForm;
	codeLocked: boolean;
	/** The list is refreshing after a save. */
	busy: boolean;
	tickets: CouponTicket[];
	onDone: (result: CouponResult) => void;
	onCancel: () => void;
}) {
	const id = useId();
	const [values, setValues] = useState<CouponForm>(initial);
	const [problem, setProblem] = useState<{
		field?: string | undefined;
		text: string;
	} | null>(null);
	const [saving, start] = useTransition();
	const pending = saving || busy;
	const set = (next: Partial<CouponForm>) =>
		setValues((current) => ({ ...current, ...next }));

	// What it does to each ticket it's for, as guests will see it.
	const value =
		values.kind === "percent"
			? /^\d{1,3}$/.test(values.value.trim()) &&
				Number(values.value) >= 1 &&
				Number(values.value) <= 100
				? BigInt(values.value.trim())
				: null
			: rupeesToMinor(values.value);
	const covered = tickets.filter(
		(t) => values.allTickets || values.ticketIds.includes(t.id),
	);
	const low =
		value !== null && value > 0n
			? couponTicketProblem(
					values.kind,
					value,
					covered.map((t) => ({
						name: t.name,
						priceMinor: BigInt(t.priceMinor),
					})),
				)
			: null;

	const errorFor = (field: string) =>
		problem?.field === field ? `${id}err` : undefined;

	return (
		<form
			className={styles.editor}
			aria-label={couponId ? `Edit ${initial.code}` : "New discount code"}
			noValidate
			onSubmit={(e) => {
				e.preventDefault();
				start(async () => {
					const result = await saveCoupon(eventId, couponId, values);
					if (!result.ok)
						setProblem({ field: result.field, text: result.message });
					onDone(result);
				});
			}}
		>
			<div className={styles.field}>
				<label className={styles.label} htmlFor={`${id}code`}>
					Code
				</label>
				<input
					id={`${id}code`}
					className={`${styles.input} ${styles.codeInput}`}
					value={values.code}
					maxLength={30}
					placeholder="EARLY20"
					autoComplete="off"
					autoCapitalize="characters"
					spellCheck={false}
					readOnly={codeLocked}
					aria-invalid={problem?.field === "code" || undefined}
					aria-describedby={[`${id}codeh`, errorFor("code")]
						.filter(Boolean)
						.join(" ")}
					onChange={(e) =>
						set({
							code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""),
						})
					}
				/>
				<p className={styles.hint} id={`${id}codeh`}>
					{codeLocked
						? "Guests have used it, so its name stays."
						: "3 to 30 letters, numbers, - or _"}
				</p>
			</div>

			<fieldset className={styles.field}>
				<legend className={styles.label}>Discount</legend>
				<div className={styles.discount}>
					<div className={styles.segment} role="radiogroup" aria-label="Kind">
						{(["percent", "amount"] as const).map((k) => (
							<label key={k} className={styles.segmentOption}>
								<input
									type="radio"
									name={`${id}kind`}
									checked={values.kind === k}
									onChange={() => set({ kind: k, value: "" })}
								/>
								<span>{k === "percent" ? "Percentage" : "Amount"}</span>
							</label>
						))}
					</div>
					<div className={styles.valueBox}>
						{values.kind === "amount" ? (
							<span className={styles.affix} aria-hidden="true">
								₹
							</span>
						) : null}
						<input
							id={`${id}value`}
							className={`${styles.input} ${styles.valueInput}`}
							inputMode="decimal"
							autoComplete="off"
							value={values.value}
							maxLength={values.kind === "percent" ? 3 : 12}
							placeholder={values.kind === "percent" ? "20" : "100"}
							aria-label={
								values.kind === "percent"
									? "Percentage off"
									: "Amount off, in rupees"
							}
							aria-invalid={
								problem?.field === "value" || Boolean(low) || undefined
							}
							aria-describedby={
								[low ? `${id}low` : "", errorFor("value")]
									.filter(Boolean)
									.join(" ") || undefined
							}
							onChange={(e) =>
								set({
									value: e.target.value.replace(
										values.kind === "percent" ? /[^\d]/g : /[^\d.,]/g,
										"",
									),
								})
							}
						/>
						{values.kind === "percent" ? (
							<span className={styles.affix} aria-hidden="true">
								%
							</span>
						) : null}
					</div>
				</div>
				{low ? (
					<p className={styles.fieldError} id={`${id}low`}>
						{low}
					</p>
				) : null}
			</fieldset>

			<fieldset className={styles.field}>
				<legend className={styles.label}>Tickets</legend>
				<label className={styles.choice}>
					<input
						type="radio"
						name={`${id}scope`}
						checked={values.allTickets}
						onChange={() => set({ allTickets: true })}
					/>
					<span>All paid tickets</span>
				</label>
				<label className={styles.choice}>
					<input
						type="radio"
						name={`${id}scope`}
						checked={!values.allTickets}
						onChange={() => set({ allTickets: false })}
					/>
					<span>Only some</span>
				</label>
				{!values.allTickets ? (
					<div
						className={styles.ticketPicks}
						aria-invalid={problem?.field === "tickets" || undefined}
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
								<span>
									{t.name}{" "}
									<span className={styles.muted}>
										{formatRupees(BigInt(t.priceMinor))}
									</span>
								</span>
							</label>
						))}
					</div>
				) : null}
			</fieldset>

			{value !== null && value > 0n && covered.length > 0 && !low ? (
				<ul className={styles.preview} aria-label="Prices with this code">
					{covered.map((t) => {
						const before = BigInt(t.priceMinor);
						const after = couponPrice(before, values.kind, value);
						return (
							<li key={t.id} className={styles.previewRow}>
								<span>{t.name}</span>
								<span>
									<s className={styles.muted}>{formatRupees(before)}</s>{" "}
									{after === 0n ? "Free" : formatRupees(after)}
								</span>
							</li>
						);
					})}
				</ul>
			) : null}

			<div className={styles.limits}>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}max`}>
						Most places
						<span className={styles.optional}> (optional)</span>
					</label>
					<input
						id={`${id}max`}
						className={`${styles.input} ${styles.number}`}
						inputMode="numeric"
						autoComplete="off"
						value={values.maxUses}
						maxLength={7}
						aria-describedby={[`${id}maxh`, errorFor("maxUses")]
							.filter(Boolean)
							.join(" ")}
						onChange={(e) =>
							set({ maxUses: e.target.value.replace(/[^\d]/g, "") })
						}
					/>
					<p className={styles.hint} id={`${id}maxh`}>
						A group of 3 uses 3.
					</p>
				</div>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}starts`}>
						Starts
						<span className={styles.optional}> (optional)</span>
					</label>
					<input
						id={`${id}starts`}
						type="datetime-local"
						className={`${styles.input} ${styles.when}`}
						value={values.startsAt}
						aria-describedby={errorFor("startsAt")}
						onChange={(e) => set({ startsAt: e.target.value })}
					/>
				</div>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}ends`}>
						Ends
						<span className={styles.optional}> (optional)</span>
					</label>
					<input
						id={`${id}ends`}
						type="datetime-local"
						className={`${styles.input} ${styles.when}`}
						value={values.endsAt}
						aria-describedby={errorFor("endsAt")}
						onChange={(e) => set({ endsAt: e.target.value })}
					/>
				</div>
			</div>

			{problem ? (
				<p className={styles.fieldError} id={`${id}err`} role="alert">
					{problem.text}
				</p>
			) : null}

			<div className={styles.buttons}>
				<button
					type="submit"
					className={styles.primary}
					disabled={pending || Boolean(low)}
					aria-busy={pending || undefined}
				>
					{couponId ? "Save code" : "Make code"}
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
