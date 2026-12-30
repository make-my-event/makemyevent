// Creates or updates the storage buckets in the Supabase project named by
// NEXT_PUBLIC_SUPABASE_URL, with the rules below. Safe to run again.
//
//   pnpm --filter @makemyevent/web storage:setup
//
// The bucket is public to read: posters are shown on public event pages,
// and every file name has a random id, so none can be guessed. Writing is
// for the server's secret key alone, and it only ever writes WebP it has
// re-encoded itself (src/lib/images.ts), so the bucket accepts nothing else.
//
// form-files holds what guests upload to a form's file question. It is
// private: nothing in it has an address anyone can open. A guest's browser
// writes one file through a one-time upload address our server issues for
// that file alone; our server then reads it back and checks its bytes
// before the file counts. It is opened only through a short-lived link our
// server makes after checking who is asking.
import { createClient } from "@supabase/supabase-js";

const BUCKETS = {
	"event-media": {
		public: true,
		allowedMimeTypes: ["image/webp"],
		// The largest poster we write is far below this.
		fileSizeLimit: "2MB",
	},
	"form-files": {
		public: false,
		// What a guest's browser may send. The server checks the bytes after.
		allowedMimeTypes: [
			"application/pdf",
			"image/jpeg",
			"image/png",
			"image/webp",
		],
		// The largest a file question allows (FORM_LIMITS.fileMb).
		fileSizeLimit: "10MB",
	},
};

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY;
if (!url || !key) {
	console.error(
		"Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY in apps/web/.env.local first.",
	);
	process.exit(1);
}

const project = new URL(url).hostname.split(".")[0];
const storage = createClient(url, key, {
	auth: { persistSession: false, autoRefreshToken: false },
}).storage;

for (const [bucket, rules] of Object.entries(BUCKETS)) {
	const { data: existing } = await storage.getBucket(bucket);
	const { error } = existing
		? await storage.updateBucket(bucket, rules)
		: await storage.createBucket(bucket, rules);
	if (error) {
		console.error(`Could not set up ${bucket} on ${project}: ${error.message}`);
		process.exit(1);
	}
	console.log(
		`${existing ? "Updated" : "Created"} bucket ${bucket} on project ${project}.`,
	);
}
