import {
	DocsBody,
	DocsDescription,
	DocsPage,
	DocsTitle,
	MarkdownCopyButton,
} from "fumadocs-ui/layouts/docs/page";
import { createRelativeLink } from "fumadocs-ui/mdx";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getMDXComponents } from "@/components/mdx";
import { DOCS_ORIGIN } from "@/lib/shared";
import { source } from "@/lib/source";

export default async function Page(props: PageProps<"/[[...slug]]">) {
	const params = await props.params;
	const page = source.getPage(params.slug);
	if (!page) notFound();

	const { body: MDX, toc } = await page.data.load();
	// The home page's Markdown copy is /index.md; every other page adds .md.
	const markdownUrl = page.url === "/" ? "/index.md" : `${page.url}.md`;

	return (
		<DocsPage toc={toc} full={page.data.full}>
			<DocsTitle>{page.data.title}</DocsTitle>
			<DocsDescription className="mb-0">
				{page.data.description}
			</DocsDescription>
			<div className="flex flex-row items-center gap-2 border-b pb-6">
				<MarkdownCopyButton markdownUrl={markdownUrl} />
			</div>
			<DocsBody>
				<MDX
					components={getMDXComponents({
						// Lets an article link to another by its file path.
						a: createRelativeLink(source, page),
					})}
				/>
			</DocsBody>
		</DocsPage>
	);
}

export async function generateStaticParams() {
	return source.generateParams();
}

export async function generateMetadata(
	props: PageProps<"/[[...slug]]">,
): Promise<Metadata> {
	const params = await props.params;
	const page = source.getPage(params.slug);
	if (!page) notFound();

	return {
		title:
			page.url === "/" ? { absolute: "MakeMyEvent Docs" } : page.data.title,
		description: page.data.description,
		alternates: { canonical: new URL(page.url, DOCS_ORIGIN).href },
	};
}
