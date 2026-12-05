import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
// Straight from the file: the package index imports without extensions.
import { RESERVED_HANDLES } from "../../../../packages/core/src/organizations.ts";

/**
 * An organization's page is makemyevent.org/{handle}, beside the site's own
 * pages. Every top-level route must be a reserved handle, or an organization
 * could take its address; and the database's list must be the same as the
 * app's, so neither lets through what the other refuses.
 */

const APP = join(import.meta.dirname, "..", "app");

/** Folders that become a path segment: not (groups), _private or [params]. */
function routeSegments(dir: string): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const name = entry.name;
		if (name.startsWith("_") || name.startsWith("[")) continue;
		if (name.startsWith("(") && name.endsWith(")"))
			found.push(...routeSegments(join(dir, name)));
		else found.push(name);
	}
	return found;
}

test("every top-level route is a reserved handle", () => {
	const missing = routeSegments(APP).filter(
		(segment) => !RESERVED_HANDLES.has(segment) && segment.length >= 3,
	);
	assert.deepEqual(
		missing,
		[],
		"Add these to RESERVED_HANDLES (packages/core) and app.handle_reserved",
	);
});

test("the database reserves the same handles", () => {
	const migrations = join(
		import.meta.dirname,
		"../../../../packages/db/prisma/migrations",
	);
	// The latest definition of app.handle_reserved wins.
	let latest = "";
	for (const folder of readdirSync(migrations).sort()) {
		if (!/^\d/.test(folder)) continue;
		const sql = readFileSync(join(migrations, folder, "migration.sql"), "utf8");
		const match = sql.match(
			/FUNCTION app\.handle_reserved\(handle text\)[\s\S]*?ARRAY\[([\s\S]*?)\]/,
		);
		if (match?.[1]) latest = match[1];
	}
	const inDatabase = new Set(
		[...latest.matchAll(/'([^']+)'/g)].map((found) => found[1]),
	);
	assert.deepEqual([...inDatabase].sort(), [...RESERVED_HANDLES].sort());
});
