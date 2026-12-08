import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BillingDetails } from "@/app/dashboard/payouts/billing-form";
import {
	saveBillingDetails,
	savePayoutDetails,
} from "@/app/dashboard/payouts/payout-actions";
import { savedBilling, savedPayout } from "@/app/dashboard/payouts/payout-data";
import { PayoutDetails } from "@/app/dashboard/payouts/payout-form";
import { billingView, savedView } from "@/app/dashboard/payouts/saved-view";
import { asUser } from "@/lib/db";
import { requireUser } from "@/lib/require-user";
import { orgSettings, settingsPath } from "../load-org";
import styles from "../settings.module.css";

type Props = { params: Promise<{ handle: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { org } = await orgSettings((await params).handle);
	return {
		title: `Bank and billing · ${org.name}`,
		robots: { index: false, follow: false },
	};
}

/**
 * Where the organization's ticket money goes, and who its invoices are made
 * out to: the defaults for every event of its. Its owner and admins only, with both sign-in
 * steps; anyone else on the team gets "not found", as for a section their
 * role doesn't open.
 */
export default async function BillingPage({ params }: Props) {
	const { handle } = await params;
	const { org, role } = await orgSettings(handle);
	if (role !== "owner" && role !== "admin") notFound();
	const user = await requireUser(settingsPath(handle, "billing"), "people");
	const scope = { kind: "org", orgId: org.id, handle: org.handle } as const;
	const [saved, billing] = await asUser(user, async (tx) => {
		const payout = await savedPayout(tx, scope);
		const billed = await savedBilling(tx, scope);
		return [payout, billed] as const;
	});

	return (
		<div className={styles.profile}>
			<PayoutDetails
				saved={savedView(saved)}
				action={savePayoutDetails.bind(null, scope)}
				lead={`Withdrawals from ${org.name}'s events go here, unless an event's Finance page sets its own. The owner is emailed whenever these change.`}
			/>
			<BillingDetails
				saved={billingView(billing)}
				action={saveBillingDetails.bind(null, scope)}
				lead={`Who MakeMyEvent's fee invoices for ${org.name}'s events are made out to, and the PAN withdrawals are recorded against. An event's Finance page can set its own.`}
			/>
		</div>
	);
}
