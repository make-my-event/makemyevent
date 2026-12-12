import "server-only";
import { asVisitor } from "@/lib/db";

/** What app.transfer_view returns (20261218140000_ticket_transfers). */
export type TransferView = {
	/** lapsed: the holder checked in or cancelled, or the event started. */
	state: "pending" | "accepted" | "withdrawn" | "lapsed";
	event_id: string;
	event_title: string;
	starts_at: Date | null;
	time_zone: string | null;
	ticket_id: string;
	ticket_name: string;
	from_name: string;
	to_name: string;
	to_email: string;
	to_registration_id: string | null;
	key_version: number;
};

/**
 * A transfer by its token's hash, and its event's form as it is now: what
 * the accept page shows and the accept action checks. Null for no such
 * transfer.
 */
export async function loadTransfer(hash: string) {
	return asVisitor(async (tx) => {
		const view = (
			await tx.$queryRaw<TransferView[]>`
				SELECT * FROM app.transfer_view(decode(${hash}, 'hex'))`
		)[0];
		if (!view) return null;
		const formFields = await tx.formField.findMany({
			where: { eventId: view.event_id, archivedAt: null },
			orderBy: { position: "asc" },
			select: {
				id: true,
				kind: true,
				core: true,
				label: true,
				placeholder: true,
				help: true,
				required: true,
				settings: true,
				showIf: true,
			},
		});
		return { view, formFields };
	});
}
