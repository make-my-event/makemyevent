import { notFound } from "next/navigation";
import { findGuide, USE_CASES } from "@/lib/guides";
import { GuidePage, guideMetadata } from "../../guide-page";
import { USE_CASE_SECTION } from "../section";

type Props = { params: Promise<{ slug: string }> };

// Every page is known at build; any other address is a 404, not a render.
export const dynamicParams = false;

export function generateStaticParams() {
	return USE_CASES.map((page) => ({ slug: page.slug }));
}

export async function generateMetadata({ params }: Props) {
	const page = findGuide(USE_CASES, (await params).slug);
	return page ? guideMetadata(USE_CASE_SECTION, page) : {};
}

export default async function UseCasePage({ params }: Props) {
	const page = findGuide(USE_CASES, (await params).slug);
	if (!page) notFound();
	return (
		<GuidePage section={USE_CASE_SECTION} page={page} related={USE_CASES} />
	);
}
