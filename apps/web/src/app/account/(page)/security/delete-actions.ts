"use server";

import { redirect } from "next/navigation";
import { asUser } from "@/lib/db";
import { limited } from "@/lib/rate-limit";
import { sensitiveAction } from "@/lib/require-user";
import { deleteSignIn } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { BLOCKER_TEXT, blockersIn } from "./account-deletion";

const HERE = "/account/security";

export type DeleteAccountState = { error: string; attempt: number } | null;

/**
 * Deletes the signed-in person's account, as the database allows it
 * (20261219100000_account_deletion): their data first, then their sign-in at
 * Supabase, in one transaction, so a failure in either leaves both as they
 * were. Asks for a code from the last two hours, if they have an
 * authenticator, and for their email typed out, as GitHub asks for a name.
 */
export async function deleteAccount(
	previous: DeleteAccountState,
	form: FormData,
): Promise<DeleteAccountState> {
	const attempt = (previous?.attempt ?? 0) + 1;
	const user = await sensitiveAction(HERE, "self");

	const typed = form.get("confirm");
	const email = (user.email ?? "").toLowerCase();
	if (
		typeof typed !== "string" ||
		!email ||
		typed.trim().toLowerCase() !== email
	)
		return { error: `Type ${email} to confirm.`, attempt };

	const slow = await limited("account.delete", { user: user.id });
	if (slow) return { error: slow.message, attempt };

	try {
		await asUser(user, async (tx) => {
			await tx.$queryRaw`SELECT app.delete_my_account()`;
			await deleteSignIn(user.id);
		});
	} catch (error) {
		const text = error instanceof Error ? error.message : "";
		const blockers = blockersIn(text);
		if (blockers.length > 0)
			return {
				error: blockers.map((b) => BLOCKER_TEXT[b]).join(" "),
				attempt,
			};
		console.error("account delete failed", { userId: user.id });
		return {
			error: "We couldn't delete your account. Nothing was changed. Try again.",
			attempt,
		};
	}

	// The sign-in is already gone at Supabase; this clears its cookies.
	const supabase = await createClient();
	await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
	redirect("/signin?error=account_deleted");
}
