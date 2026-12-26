import type { Metadata } from "next";
import { asUser } from "@/lib/db";
import { mustKeepTwoStep, requireUser, setupHref } from "@/lib/require-user";
import { getLiveUser } from "@/lib/supabase/identity";
import { verifiedTotp } from "@/lib/two-step";
import { recoveryCodesLeft } from "@/lib/two-step-store";
import styles from "@/app/signin/two-step.module.css";
import { BLOCKER_TEXT, type Blocker } from "./account-deletion";
import { DeleteAccount } from "./delete-account";
import { SecurityPanel } from "./security-panel";

export const metadata: Metadata = {
	title: "Account security",
	robots: { index: false, follow: false },
};

const HERE = "/account/security";

/** A person's two-step sign-in, recovery codes and other devices. */
export default async function SecurityPage() {
	const user = await requireUser(HERE, "self");
	const [required, codesLeft, blockers, live] = await Promise.all([
		mustKeepTwoStep(user),
		user.hasAuthenticator ? recoveryCodesLeft(user) : 0,
		asUser(user, async (tx) => {
			const [row] = await tx.$queryRaw<{ b: string[] }[]>`
				SELECT app.account_deletion_blockers() AS b
			`;
			return (row?.b ?? []).filter((b): b is Blocker => b in BLOCKER_TEXT);
		}),
		// When it was added: only Supabase's own record has that.
		user.hasAuthenticator ? getLiveUser() : null,
	]);
	const added = verifiedTotp(live?.factors)[0]?.created_at;

	return (
		<main className={styles.page}>
			<h1 className={styles.h1}>Account security</h1>
			<SecurityPanel
				isOn={user.hasAuthenticator}
				required={required}
				codesLeft={codesLeft}
				since={
					added
						? new Intl.DateTimeFormat("en-US", {
								dateStyle: "long",
								timeZone: "UTC",
							}).format(new Date(added))
						: null
				}
				setupHref={setupHref(HERE)}
			/>
			<DeleteAccount
				email={(user.email ?? "").toLowerCase()}
				blockers={blockers.map((b) => BLOCKER_TEXT[b])}
			/>
		</main>
	);
}
