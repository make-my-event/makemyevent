import {
	checkLinks,
	updateOrganizationInput,
	type UpdateOrganizationInput,
} from "@makemyevent/core";
import { Prisma } from "@makemyevent/db";
import { asUser } from "@/lib/db";
import { env } from "@/lib/env";
import { ImageRejected, processLogo, UPLOAD_MAX_BYTES } from "@/lib/images";
import { publicPageChanged } from "@/lib/public-event";
import { publicOrgChanged } from "@/lib/public-org";
import { limited, tooMany } from "@/lib/rate-limit";
import { putImage, removeImages } from "@/lib/storage";
import { getCurrentUser } from "@/lib/supabase/identity";
import { nextStep } from "@/lib/two-step";

/**
 * Saves an organization's profile from its settings: PATCH, multipart, every
 * field of the form, the social links as JSON in `links`, and either a new
 * `logo` or `removeLogo=1`. The address (handle) never changes.
 *
 * A route rather than a server action for the same reason as creating one:
 * a logo can be larger than a server action accepts.
 *
 * Order: everything is checked and a new logo decoded first. The new logo
 * is stored, then the row and its links are written in one transaction
 * under row-level security, which also decides who may. The old logo file
 * goes only once that has committed; on failure the new one goes instead.
 */

type Field = keyof UpdateOrganizationInput | "logo" | "links";

function answer(
	status: number,
	message: string,
	field: Field | null = null,
	linkIndex?: number,
) {
	return Response.json(
		{
			error: message,
			field,
			...(linkIndex === undefined ? {} : { linkIndex }),
		},
		{ status, headers: { "Cache-Control": "no-store" } },
	);
}

class NotFound extends Error {}
class ParentNotOwned extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(form: FormData, key: string): string | null {
	const value = form.get(key);
	return typeof value === "string" ? value : null;
}

export async function PATCH(
	request: Request,
	{ params }: { params: Promise<{ id: string }> },
) {
	if (request.headers.get("origin") !== new URL(env.appUrl).origin)
		return answer(403, "Requests must come from this site.");
	const user = await getCurrentUser();
	if (!user) return answer(401, "Sign in to change this organization.");
	if (nextStep(user, "self", false) !== "go")
		return answer(
			403,
			"Enter your two-step sign-in code first, then try again.",
		);

	const { id } = await params;
	if (!UUID.test(id)) return answer(404, "This organization doesn't exist.");

	const stated = Number(request.headers.get("content-length") ?? "0");
	if (stated > UPLOAD_MAX_BYTES + 64 * 1024)
		return answer(413, "Use an image under 4 MB.", "logo");

	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return answer(400, "That form could not be read. Try again.");
	}

	const parsed = updateOrganizationInput.safeParse({
		name: text(form, "name"),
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
	if (input.parentId === id)
		return answer(422, "An organization can't be part of itself.", "parentId");

	let linksInput: unknown;
	try {
		linksInput = JSON.parse(text(form, "links") ?? "[]");
	} catch {
		return answer(422, "Check the social links.", "links");
	}
	const links = checkLinks(linksInput);
	if (!links.ok)
		return answer(422, links.message, "links", links.index ?? undefined);

	const slow = await limited("org.update", { user: user.id });
	if (slow) return tooMany(slow);

	// A new logo, decoded and re-encoded before anything is written.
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
	const removeLogo = text(form, "removeLogo") === "1";

	const newPath = logo ? `orgs/${id}/logo-${crypto.randomUUID()}` : null;
	const newFile = newPath ? `${newPath}-256.webp` : null;
	if (logo && newFile) await putImage(newFile, logo);

	let saved: {
		handle: string;
		oldLogo: string | null;
		events: { id: string; slug: string }[];
	};
	try {
		saved = await asUser(user, async (tx) => {
			const org = await tx.organization.findUnique({
				where: { id },
				select: { handle: true, logoPath: true, ownerUserId: true },
			});
			if (!org) throw new NotFound();
			// The owner and admins edit the profile.
			const [access] = await tx.$queryRaw<{ role: string | null }[]>`
				SELECT app.org_access(${id}::uuid) AS role
			`;
			if (access?.role !== "owner" && access?.role !== "admin")
				throw new NotFound();
			// Row-level security says the same; asked first so the person
			// hears which field is wrong. A parent is the owner's, whoever edits.
			if (input.parentId) {
				const parent = await tx.organization.findFirst({
					where: { id: input.parentId, ownerUserId: org.ownerUserId },
					select: { id: true },
				});
				if (!parent) throw new ParentNotOwned();
			}
			const logoPath = newPath ?? (removeLogo ? null : org.logoPath);
			await tx.organization.update({
				where: { id },
				data: {
					name: input.name,
					kind: input.kind,
					city: input.city,
					tagline: input.tagline,
					parentId: input.parentId,
					logoPath,
				},
				select: { id: true },
			});
			await tx.organizationLink.deleteMany({ where: { organizationId: id } });
			if (links.values.length > 0)
				await tx.organizationLink.createMany({
					data: links.values.map((link, position) => ({
						organizationId: id,
						kind: link.kind,
						url: link.url,
						position,
					})),
				});
			// Its events show its name and logo as host.
			const events = await tx.event.findMany({
				where: { organizationId: id },
				select: { id: true, slug: true },
			});
			return {
				handle: org.handle,
				oldLogo: logoPath === org.logoPath ? null : org.logoPath,
				events,
			};
		});
	} catch (error) {
		if (newFile) await removeImages([newFile]).catch(() => {});
		if (error instanceof NotFound)
			return answer(
				404,
				"This organization doesn't exist, or you can't edit it.",
			);
		if (error instanceof ParentNotOwned)
			return answer(
				422,
				"Choose a parent organization from the list.",
				"parentId",
			);
		if (isLoop(error))
			return answer(
				422,
				"That organization is already part of this one. Choose another.",
				"parentId",
			);
		throw error;
	}

	if (saved.oldLogo)
		await removeImages([`${saved.oldLogo}-256.webp`]).catch(() => {});
	publicOrgChanged(saved.handle);
	for (const event of saved.events) publicPageChanged(event.id, event.slug);

	return Response.json(
		{ ok: true },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

/** The database's guard against A under B under A. */
function isLoop(error: unknown): boolean {
	return error instanceof Prisma.PrismaClientUnknownRequestError ||
		error instanceof Prisma.PrismaClientKnownRequestError
		? error.message.includes("organizations_parent_loop")
		: false;
}
