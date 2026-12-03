import { notFound } from "next/navigation";
import { findGuide, COMPARISONS } from "@/lib/guides";
import { GuidePage, guideMetadata } from "../../guide-page";
import { COMPARE_SECTION } from "../section";

type Props = { params: Promise<{ slug: string }> };

// Every page is known at build; any other address is a 404, not a render.
export const dynamicParams = false;

export function generateStaticParams() {
	return COMPARISONS.map((page) => ({ slug: page.slug }));
}

export async function generateMetadata({ params }: Props) {
	const page = findGuide(COMPARISONS, (await params).slug);
	return page ? guideMetadata(COMPARE_SECTION, page) : {};
}

export default async function ComparePage({ params }: Props) {
	const page = findGuide(COMPARISONS, (await params).slug);
	if (!page) notFound();
	return (
		<GuidePage section={COMPARE_SECTION} page={page} related={COMPARISONS} />
	);
}
