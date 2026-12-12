"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { openCheckout } from "@/app/event/[slug]/checkout";
import { claimOffer, payOffer } from "./offer-actions";
import styles from "./ticket.module.css";

/**
 * The offer's one button: "Claim your place" for a free ticket, "Pay ₹500"
 * for a paid one, which goes to Cashfree's page. A claimed place shows at
 * once (the page reloads as a live ticket); a paid one when the payment is
 * settled, on the order page Cashfree returns to.
 */
export function OfferClaim({
	token,
	total,
}: {
	token: string;
	/** "₹515.00" with any fee, for a paid ticket; null for a free one. */
	total: string | null;
}) {
	const router = useRouter();
	const [pending, start] = useTransition();
	const [leaving, setLeaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	function act() {
		setError(null);
		start(async () => {
			const result = total ? await payOffer(token) : await claimOffer(token);
			if (!result.ok) {
				setError(result.message);
				return;
			}
			if ("claimed" in result) {
				router.refresh();
				return;
			}
			setLeaving(true);
			try {
				await openCheckout(result.pay);
			} catch {
				setLeaving(false);
				setError(
					"The payment page couldn't open. Check your connection, or turn off a content blocker for this site, and try again.",
				);
			}
		});
	}

	const busy = pending || leaving;
	return (
		<div className={styles.block}>
			<button
				type="button"
				className={styles.show}
				onClick={act}
				disabled={busy}
				aria-busy={busy}
			>
				{leaving
					? "Opening payment…"
					: pending
						? total
							? "Holding your place…"
							: "Claiming…"
						: total
							? `Pay ${total}`
							: "Claim your place"}
			</button>
			{error ? (
				<p className={styles.offerError} role="alert">
					{error}
				</p>
			) : null}
		</div>
	);
}
