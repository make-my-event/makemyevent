import type { Metadata } from "next";
import { BillingDetails } from "@/app/dashboard/payouts/billing-form";
import {
	saveBillingDetails,
	savePayoutDetails,
} from "@/app/dashboard/payouts/payout-actions";
import { savedBilling, savedPayout } from "@/app/dashboard/payouts/payout-data";
import { PayoutDetails } from "@/app/dashboard/payouts/payout-form";
import { billingView, savedView } from "@/app/dashboard/payouts/saved-view";
import styles from "@/app/dashboard/payouts/payouts.module.css";
import { asUser } from "@/lib/db";
import { requireUser } from "@/lib/require-user";

export const metadata: Metadata = {
	title: "Payout details",
	robots: { index: false, follow: false },
};

const HERE = "/account/payouts";

/**
 * Where a person's own events' ticket money goes: the events they host
 * themselves, not an organization's. Both sign-in steps, always.
 */
export default async function AccountPayoutsPage() {
	const user = await requireUser(HERE, "people");
	const scope = { kind: "user", userId: user.id } as const;
	const [saved, billing] = await asUser(user, async (tx) => {
		const payout = await savedPayout(tx, scope);
		const billed = await savedBilling(tx, scope);
		return [payout, billed] as const;
	});

	return (
		<main className={styles.accountPage}>
			<h1 className={styles.pageTitle}>Payout details</h1>
			<PayoutDetails
				saved={savedView(saved)}
				action={savePayoutDetails.bind(null, scope)}
				told="you"
				lead="Withdrawals from events you host yourself go here, unless an event's Finance page sets its own. Organizations have their own, on the organization's Finance page."
			/>
			<BillingDetails
				saved={billingView(billing)}
				action={saveBillingDetails.bind(null, scope)}
				told="you"
				lead="Who MakeMyEvent's fee invoices for events you host yourself are made out to, and the PAN withdrawals are recorded against."
			/>
		</main>
	);
}
