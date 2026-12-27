import type { Metadata } from "next";
import { asUser } from "@/lib/db";
import { requireUser, setupHref } from "@/lib/require-user";
import { getLiveUser } from "@/lib/supabase/identity";
import { deviceName, maskedAddress, timeAgo } from "@/lib/device-name";
import { verifiedTotp } from "@/lib/two-step";
import { recoveryCodesLeft } from "@/lib/two-step-store";
import styles from "@/app/signin/two-step.module.css";
import { BLOCKER_TEXT, type Blocker } from "./account-deletion";
import { DeleteAccount } from "./delete-account";
import type { DeviceView } from "./devices";
import { SecurityPanel } from "./security-panel";

export const metadata: Metadata = {
	title: "Account security",
	robots: { index: false, follow: false },
};

const HERE = "/account/security";

/** A person's two-step sign-in, recovery codes and signed-in devices. */
export default async function SecurityPage() {
	const user = await requireUser(HERE, "self");
	const [codesLeft, blockers, live, sessions] = await Promise.all([
		user.hasAuthenticator ? recoveryCodesLeft(user) : 0,
		asUser(user, async (tx) => {
			const [row] = await tx.$queryRaw<{ b: string[] }[]>`
				SELECT app.account_deletion_blockers() AS b
			`;
			return (row?.b ?? []).filter((b): b is Blocker => b in BLOCKER_TEXT);
		}),
		// When it was added: only Supabase's own record has that.
		user.hasAuthenticator ? getLiveUser() : null,
		asUser(
			user,
			(tx) =>
				tx.$queryRaw<
					{
						id: string;
						signed_in_at: Date;
						active_at: Date;
						user_agent: string | null;
						ip: string | null;
					}[]
				>`SELECT id, signed_in_at, active_at, user_agent, ip FROM app.my_sessions()`,
		),
	]);
	const now = new Date();
	const devices: DeviceView[] = sessions
		.map((s) => ({
			id: s.id,
			name: deviceName(s.user_agent),
			address: maskedAddress(s.ip),
			signedIn: timeAgo(s.signed_in_at, now),
			active: s.id === user.sessionId ? "now" : timeAgo(s.active_at, now),
			current: s.id === user.sessionId,
		}))
		.sort((a, b) => Number(b.current) - Number(a.current));
	const added = verifiedTotp(live?.factors)[0]?.created_at;

	return (
		<main className={styles.page}>
			<h1 className={styles.h1}>Account security</h1>
			<SecurityPanel
				isOn={user.hasAuthenticator}
				devices={devices}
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
