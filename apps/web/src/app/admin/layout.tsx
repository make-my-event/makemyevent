import { ConfirmAccessProvider } from "@/components/confirm-access";
import { SiteHeader } from "@/components/site-header";

/** MakeMyEvent's own work: for platform admins, never linked from the site. */
export default function AdminLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	return (
		<>
			<SiteHeader />
			<ConfirmAccessProvider>{children}</ConfirmAccessProvider>
		</>
	);
}
