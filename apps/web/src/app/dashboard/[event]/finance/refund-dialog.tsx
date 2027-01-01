"use client";

import {
	formatRupees,
	type RefundKind,
	refundKinds,
	refundSums,
} from "@makemyevent/core";
import {
	useActionState,
	useCallback,
	useEffect,
	useId,
	useState,
	useTransition,
} from "react";
import { ErrorIcon } from "@/components/error-icon";
import form from "../../payouts/payouts.module.css";
import { Popup } from "../../popup";
import styles from "./finance.module.css";
import type {
	RefundOptions,
	RefundResult,
	refundOptions,
} from "./refund-actions";

type Action = (previous: RefundResult, data: FormData) => Promise<RefundResult>;

/** A key for this one refund: pressing twice asks once. */
function newKey(): string {
	return crypto.randomUUID().replaceAll("-", "");
}

/**
 * A transaction's Refund button, and the popup it opens: which places, how
 * much, and what each side pays, before anything happens. The server works
 * every amount out again; these are the same sums (packages/core refunds).
 */
export function RefundButton({
	load,
	action,
	label,
}: {
	load: () => ReturnType<typeof refundOptions>;
	action: Action;
	/** The buyer, for the button's accessible name. */
	label: string;
}) {
	const [open, setOpen] = useState(false);
	const [options, setOptions] = useState<RefundOptions | null | undefined>();
	const [loading, startLoading] = useTransition();
	const [key, setKey] = useState("");
	const [seats, setSeats] = useState<number[]>([]);
	const [kind, setKind] = useState<RefundKind>("full");
	const [state, formAction, pending] = useActionState(action, null);
	const [done, setDone] = useState<string | null>(null);
	const kindName = useId();
	const close = useCallback(() => setOpen(false), []);

	useEffect(() => {
		if (!open) return;
		setKey(newKey());
		setDone(null);
		setOptions(undefined);
		startLoading(async () => {
			const loaded = await load().catch(() => null);
			setOptions(loaded);
			const free = loaded?.places.filter((p) => !p.refunded) ?? [];
			// A team, or a single place, has nothing to choose.
			setSeats(
				loaded && (loaded.team || free.length === 1)
					? free.map((p) => p.seat)
					: [],
			);
			setKind("full");
		});
	}, [open, load]);

	useEffect(() => {
		if (state?.ok) setDone(state.message);
	}, [state]);

	const sums =
		options && seats.length > 0
			? refundSums(
					{
						feePaidBy: options.feePaidBy,
						quantity: options.quantity,
						refundedPlaces: options.refundedPlaces,
						totalMinor: BigInt(options.totalMinor),
						gatewayFeeMinor: BigInt(options.gatewayFeeMinor),
						platformFeeMinor: BigInt(options.platformFeeMinor),
						organizerShareMinor: BigInt(options.organizerShareMinor),
					},
					seats.length,
					kind,
				)
			: null;
	const kinds = options ? refundKinds(options) : [];
	const free = options?.places.filter((p) => !p.refunded) ?? [];
	const toggle = (seat: number, on: boolean) =>
		setSeats((now) =>
			on ? [...now, seat].sort((a, b) => a - b) : now.filter((s) => s !== seat),
		);

	return (
		<>
			<button
				type="button"
				className={styles.rowAction}
				onClick={() => setOpen(true)}
				aria-label={`Refund ${label}`}
			>
				Refund
			</button>
			<Popup open={open} onClose={close} title="Refund">
				{done ? (
					<div className={form.form}>
						<p className={styles.confirmText} role="status">
							{done}
						</p>
						<div className={form.actions}>
							<button type="button" className={form.primary} onClick={close}>
								Done
							</button>
						</div>
					</div>
				) : options === undefined || loading ? (
					<p className={styles.confirmText} aria-busy="true">
						Loading the order…
					</p>
				) : options === null ? (
					<p className={styles.confirmText} role="alert">
						This order can’t be refunded here. Reload the page.
					</p>
				) : options.tooOld ? (
					<p className={styles.confirmText}>
						It was paid more than six months ago, so Cashfree can’t refund it
						any more.
					</p>
				) : (
					<form data-confirm-access action={formAction} className={form.form}>
						<input type="hidden" name="key" value={key} />
						<fieldset className={styles.refundPlaces}>
							<legend className={form.label}>
								{options.team
									? "A team ticket is refunded whole"
									: free.length === 1
										? "Place"
										: "Places to refund"}
							</legend>
							{options.places.map((p) => (
								<label key={p.seat} className={styles.refundPlace}>
									<input
										type="checkbox"
										name="seat"
										value={p.seat}
										checked={p.refunded || seats.includes(p.seat)}
										disabled={p.refunded || options.team || free.length === 1}
										onChange={(e) => toggle(p.seat, e.target.checked)}
									/>
									<span className={styles.refundPlaceText}>
										<span className={styles.name}>{p.name}</span>
										<span className={styles.email}>
											{p.refunded
												? "Refunded"
												: p.status === "cancelled"
													? `${p.email} · cancelled`
													: p.email}
										</span>
									</span>
								</label>
							))}
							{/* Disabled boxes aren’t sent: the chosen seats are. */}
							{options.team || free.length === 1
								? seats.map((s) => (
										<input key={s} type="hidden" name="seat" value={s} />
									))
								: null}
						</fieldset>

						{kinds.length > 1 ? (
							<fieldset className={form.methods}>
								<legend>What goes back</legend>
								<label className={form.method}>
									<input
										type="radio"
										name="kind"
										value="full"
										checked={kind === "full"}
										onChange={() => setKind("full")}
									/>
									Everything they paid
								</label>
								<label className={form.method}>
									<input
										type="radio"
										name="kind"
										value="price"
										checked={kind === "price"}
										onChange={() => setKind("price")}
									/>
									Ticket price only
								</label>
							</fieldset>
						) : (
							<input type="hidden" name="kind" value="full" />
						)}

						{sums ? (
							<dl className={styles.refundSums} aria-live="polite">
								<div>
									<dt>{options.buyer} gets back</dt>
									<dd className={styles.num}>{formatRupees(sums.amount)}</dd>
								</div>
								<div>
									<dt>From your balance</dt>
									<dd className={styles.num}>{formatRupees(sums.organizer)}</dd>
								</div>
								{sums.amount > sums.organizer ? (
									<div>
										<dt>Our platform fee, returned</dt>
										<dd className={styles.num}>
											{formatRupees(sums.amount - sums.organizer)}
										</dd>
									</div>
								) : null}
							</dl>
						) : null}
						<p className={styles.refundWarn} id={`${kindName}-warn`}>
							This can’t be undone. The places are cancelled now, and the money
							reaches the guest in 5 to 7 working days.
							{kind === "full" && options.feePaidBy === "guest"
								? " Cashfree keeps its gateway fee, so that part comes from your balance."
								: ""}
						</p>
						{state && !state.ok ? (
							<p className={form.formError} role="alert">
								<ErrorIcon />
								{state.message}
							</p>
						) : null}
						<div className={form.actions}>
							<button
								type="button"
								className={form.secondary}
								onClick={close}
								disabled={pending}
							>
								Keep it
							</button>
							<button
								type="submit"
								className={form.primary}
								disabled={pending || !sums || !key}
								aria-busy={pending || undefined}
								aria-describedby={`${kindName}-warn`}
							>
								{pending
									? "Refunding…"
									: sums
										? `Refund ${formatRupees(sums.amount)}`
										: "Choose places"}
							</button>
						</div>
					</form>
				)}
			</Popup>
		</>
	);
}

/** A refund Cashfree refused: send it again. */
export function RetryRefund({ action }: { action: Action }) {
	const [state, formAction, pending] = useActionState(action, null);
	return (
		<form data-confirm-access action={formAction} className={styles.retryForm}>
			<button
				type="submit"
				className={styles.rowAction}
				disabled={pending}
				aria-busy={pending || undefined}
			>
				{pending ? "Retrying…" : "Retry refund"}
			</button>
			{state ? (
				<span className={styles.caption} role={state.ok ? "status" : "alert"}>
					{state.message}
				</span>
			) : null}
		</form>
	);
}
