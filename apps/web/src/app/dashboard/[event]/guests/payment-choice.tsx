"use client";

import { formatRupees, PAID_HOW, PAID_HOW_LABELS } from "@makemyevent/core";
import { useId } from "react";
import styles from "./guests.module.css";
import { Select } from "@/components/ui/select";

/** A ticket's price as the amount field starts it: "500" or "499.50". */
export function priceAsTyped(minor: string | undefined): string {
	if (!minor) return "";
	const value = BigInt(minor);
	const fraction = value % 100n;
	return fraction === 0n
		? (value / 100n).toString()
		: `${value / 100n}.${fraction.toString().padStart(2, "0")}`;
}

/** Whether a ticket costs anything: then the team says how a guest paid. */
export const isPaidTicket = (priceMinor: string | undefined) =>
	Boolean(priceMinor && priceMinor !== "0");

/** What a new guest on a paid ticket starts as: cash, at the ticket's price. */
export const DEFAULT_PAID_HOW = "cash";

/**
 * The payment the form shows and sends. Until the team changes it, a new
 * guest is cash at the ticket's price; an existing guest shows what was
 * recorded, nothing filled in for them.
 */
export function paymentAsShown(
	how: string,
	amount: string,
	priceMinor: string | undefined,
	useDefault: boolean,
): { how: string; amount: string } {
	if (how || !useDefault) return { how, amount };
	return { how: DEFAULT_PAID_HOW, amount: priceAsTyped(priceMinor) };
}

/**
 * How a guest the team adds on a paid ticket paid: complimentary, or money
 * the organizer took directly, and how much. A dropdown beside the amount.
 * Invite guest, walk-ins and bulk upload all ask it.
 */
export function PaymentChoice({
	question,
	priceMinor,
	how,
	amount,
	problem,
	onHow,
	onAmount,
}: {
	question: string;
	priceMinor: string;
	how: string;
	amount: string;
	problem: string | null;
	onHow: (how: string) => void;
	onAmount: (amount: string) => void;
}) {
	const id = useId();
	const paid = how !== "" && how !== "complimentary";
	return (
		<div className={styles.formRow}>
			<div className={styles.payRow}>
				<label className={styles.formRow}>
					<span className={styles.formLabel}>{question}</span>
					<Select
						className={styles.select}
						value={how}
						aria-describedby={`${id}hint`}
						aria-invalid={problem ? true : undefined}
						onChange={(event) => {
							const choice = event.target.value;
							onHow(choice);
							if (choice !== "complimentary")
								onAmount(amount || priceAsTyped(priceMinor));
						}}
					>
						{how === "" ? (
							<option value="" disabled>
								Choose…
							</option>
						) : null}
						{PAID_HOW.map((choice) => (
							<option key={choice} value={choice}>
								{PAID_HOW_LABELS[choice]}
							</option>
						))}
					</Select>
				</label>
				{paid ? (
					<label className={styles.formRow}>
						<span className={styles.formLabel}>Amount (₹)</span>
						<input
							className={styles.amountInput}
							inputMode="decimal"
							autoComplete="off"
							value={amount}
							aria-invalid={problem ? true : undefined}
							onChange={(event) => {
								// Typing over the default keeps the default's method.
								onHow(how);
								onAmount(event.target.value.replace(/[^\d.,]/g, ""));
							}}
						/>
					</label>
				) : null}
			</div>
			<span className={styles.formHint} id={`${id}hint`}>
				{formatRupees(BigInt(priceMinor))} ticket. Paid to you directly: no fee,
				not in your payouts.
			</span>
			{problem ? <span className={styles.fieldError}>{problem}</span> : null}
		</div>
	);
}
