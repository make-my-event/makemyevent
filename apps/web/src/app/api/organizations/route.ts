import {
	ORG_CAP,
	createOrganizationInput,
	numberedHandle,
	type CreateOrganizationInput,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { displayNameOf } from "@/app/dashboard/workspaces";
import { BUSINESS } from "@/lib/business";
import { asUser } from "@/lib/db";
import { env } from "@/lib/env";
import { ImageRejected, processLogo, UPLOAD_MAX_BYTES } from "@/lib/images";
import { publicOrgChanged } from "@/lib/public-org";
import { limited, tooMany } from "@/lib/rate-limit";
import { putImage, removeImages } from "@/lib/storage";
import { type CurrentUser, getCurrentUser } from "@/lib/supabase/identity";
import { nextStep } from "@/lib/two-step";

/**
 * Creates an organization from the Create an Organization page: POST,
 * multipart, every field of the form and an optional `logo`.
 *
 * A route rather than a server action, because a logo can be larger than
 * the 1 MB a server action accepts (see api/events/[id]/media). In exchange
 * it refuses requests from any other site itself.
 *
 * Order: the input is checked and the logo decoded before anything is
 * written, so a bad file fails with nothing left behind. The logo is stored
 * under the new organization's id, then the row is written under row-level
 * security. If the row cannot be written the stored logo is removed.
 *
 * A handle filled in from the name is numbered when taken (guild, guild-2…);
 * one the person typed is refused instead, so it never changes behind them.
 */

/** Which field an error belongs to, so the page can put it there. */
type Field = keyof CreateOrganizationInput | "logo";

function answer(status: number, message: string, field: Field | null = null) {
	return Response.json(
		{ error: message, field },
		{ status, headers: { "Cache-Control": "no-store" } },
	);
}

class AccountNotLinked extends Error {}
class ParentNotOwned extends Error {}

/** Numbered handles tried for a handle filled in from the name. */
const NUMBERED_ATTEMPTS = 20;

function text(form: FormData, key: string): string | null {
	const value = form.get(key);
	return typeof value === "string" ? value : null;
}

export async function POST(request: Request) {
	if (request.headers.get("origin") !== new URL(env.appUrl).origin)
		return answer(403, "Requests must come from this site.");
	const user = await getCurrentUser();
	if (!user) return answer(401, "Sign in to create an organization.");
	if (nextStep(user) !== "go")
		return answer(
			403,
			"Enter your two-step sign-in code first, then try again.",
		);

	const stated = Number(request.headers.get("content-length") ?? "0");
	if (stated > UPLOAD_MAX_BYTES + 64 * 1024)
		return answer(413, "Use an image under 4 MB.", "logo");

	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return answer(400, "That form could not be read. Try again.");
	}

	const parsed = createOrganizationInput.safeParse({
		name: text(form, "name"),
		handle: text(form, "handle"),
		handleTyped: text(form, "handleTyped") === "1",
		kind: text(form, "kind"),
		city: text(form, "city"),
		tagline: text(form, "tagline"),
		parentId: text(form, "parentId"),
	});
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return answer(
			422,
			issue?.message ?? "Check the form.",
			(issue?.path[0] as Field | undefined) ?? null,
		);
	}
	const input = parsed.data;

	const slow = await limited("org.create", { user: user.id });
	if (slow) return tooMany(slow);

	// The logo, decoded and re-encoded before anything is written.
	const file = form.get("logo");
	let logo: Buffer | null = null;
	if (file instanceof File && file.size > 0) {
		if (file.size > UPLOAD_MAX_BYTES)
			return answer(413, "Use an image under 4 MB.", "logo");
		try {
			logo = await processLogo(Buffer.from(await file.arrayBuffer()));
		} catch (error) {
			if (error instanceof ImageRejected)
				return answer(422, error.message, "logo");
			throw error;
		}
	}

	const id = crypto.randomUUID();
	const logoPath = logo ? `orgs/${id}/logo-${crypto.randomUUID()}` : null;
	const stored = logoPath ? `${logoPath}-256.webp` : null;
	if (logo && stored) await putImage(stored, logo);

	try {
		const attempts = input.handleTyped ? 1 : NUMBERED_ATTEMPTS;
		for (let attempt = 1; attempt <= attempts; attempt++) {
			const handle = numberedHandle(input.handle, attempt);
			if (await insert(user, id, handle, input, logoPath)) {
				// A visit before it existed may have cached "not found".
				publicOrgChanged(handle);
				return Response.json(
					{ id, handle },
					{ status: 201, headers: { "Cache-Control": "no-store" } },
				);
			}
		}
	} catch (error) {
		if (stored) await removeImages([stored]).catch(() => {});
		if (error instanceof ParentNotOwned)
			return answer(
				422,
				"Choose a parent organization from the list.",
				"parentId",
			);
		if (error instanceof Error && error.message.includes("org: too many"))
			return answer(
				409,
				`You already own ${ORG_CAP} organizations, the most one person can. Need more? Contact us.`,
			);
		if (error instanceof AccountNotLinked) {
			console.error(
				JSON.stringify({
					event: "create_org.account_not_linked",
					user: user.id,
				}),
			);
			return answer(
				409,
				`Your email belongs to an earlier account that was removed, so this sign-in can’t create organizations yet. Email ${BUSINESS.email} and we’ll sort it out.`,
			);
		}
		throw error;
	}

	if (stored) await removeImages([stored]).catch(() => {});
	return input.handleTyped
		? answer(409, "That slug is taken. Try another.", "handle")
		: answer(
				409,
				"Slugs like this one are taken. Type your own below.",
				"handle",
			);
}

/** One try at a handle: true once the organization exists, false if taken. */
async function insert(
	user: CurrentUser,
	id: string,
	handle: string,
	input: CreateOrganizationInput,
	logoPath: string | null,
): Promise<boolean> {
	try {
		await asUser(user, async (tx) => {
			// Their own row, on the first thing they create, from the verified
			// session; an existing row is left as it is.
			await tx.user.createMany({
				data: [
					{
						id: user.id,
						email: (user.email ?? "").toLowerCase(),
						displayName: displayNameOf(user),
					},
				],
				skipDuplicates: true,
			});
			const own = await tx.user.findUnique({
				where: { id: user.id },
				select: { id: true },
			});
			if (!own) throw new AccountNotLinked();
			// Row-level security says the same; asked first so the person
			// hears which field is wrong.
			if (input.parentId) {
				const parent = await tx.organization.findFirst({
					where: { id: input.parentId, ownerUserId: user.id },
					select: { id: true },
				});
				if (!parent) throw new ParentNotOwned();
			}
			await tx.organization.create({
				data: {
					id,
					ownerUserId: user.id,
					handle,
					name: input.name,
					kind: input.kind,
					city: input.city,
					tagline: input.tagline,
					logoPath,
					parentId: input.parentId,
				},
				select: { id: true },
			});
		});
		return true;
	} catch (error) {
		if (isHandleTaken(error)) return false;
		throw error;
	}
}

function isHandleTaken(error: unknown): boolean {
	if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
	if (error.code !== "P2002") return false;
	return JSON.stringify(error.meta ?? {}).includes("handle");
}
