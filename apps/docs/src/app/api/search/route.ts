import { createFromSource } from "fumadocs-core/search/server";
import { source } from "@/lib/source";

// The search box asks here as the reader types. The index is built from the
// articles once per server start, in memory; there is no database behind it.
export const { GET } = createFromSource(source, { language: "english" });
