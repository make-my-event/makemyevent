import { ConfirmAccessProvider } from "@/components/confirm-access";
import { SiteHeader } from "@/components/site-header";
import EventPageLoading from "./[event]/edit/loading";
import FormBuilderLoading from "./[event]/form-builder/loading";
import GuestsLoading from "./[event]/guests/loading";
import ScanLoading from "./[event]/scan-qr/loading";
import TicketsLoading from "./[event]/tickets/loading";
import FinanceLoading from "./[event]/finance/loading";
import { EventHeaderSkeleton } from "./[event]/event-header";
import SectionLoading from "./[event]/[section]/loading";
import OverviewLoading from "./[event]/overview/loading";
import PartnersLoading from "./[event]/partners/loading";
import SubEventsLoading from "./[event]/sub-events/loading";
import OrganizedLoading from "./(lists)/(organized)/loading";
import AttendingLoading from "./(lists)/attending/(list)/loading";
import PassLoading from "./(lists)/attending/[ticket]/loading";
import AttemptsLoading from "./[event]/finance/attempts/loading";
import GoodiesLoading from "./[event]/goodies/loading";
import BlocklistLoading from "./[event]/guests/blocklist/loading";
import GroupsLoading from "./[event]/guests/groups/loading";
import CertificateDesignLoading from "./[event]/post-event/certificates/[certificate]/design/loading";
import CertificatesLoading from "./[event]/post-event/certificates/loading";
import FeedbackLoading from "./[event]/post-event/feedback/loading";
import PostEventLoading from "./[event]/post-event/loading";
import PhotosLoading from "./[event]/post-event/photos/loading";
import SorryLoading from "./[event]/post-event/sorry/loading";
import ThankYouLoading from "./[event]/post-event/thank-you/loading";
import TicketDesignLoading from "./[event]/tickets/[ticket]/design/loading";
import OrgDangerLoading from "./organizations/[handle]/danger/loading";
import OrgEmailLoading from "./organizations/[handle]/email/loading";
import OrgFinanceLoading from "./organizations/[handle]/finance/loading";
import { HeadSkeleton as OrgHeadSkeleton } from "./organizations/[handle]/head-skeleton";
import OrgLoading from "./organizations/[handle]/loading";
import OrgNewLoading from "./organizations/new/loading";
import { PendingNavProvider, PendingSlot } from "./pending-nav";
import { ToolbarSkeleton } from "./toolbar-skeleton";
import backdrop from "./backdrop.module.css";

/**
 * Everything under /dashboard: the site band, then either the event lists
 * (the (lists) group, with its toolbar) or one event's dashboard
 * (/dashboard/{event}/…, with its sidebar).
 *
 * Every move inside it answers the press at once (see PendingNav): the
 * skeletons for each page are drawn here, once, and shown the moment a link
 * is pressed, without waiting on the server.
 *
 * The footer is left out. It is for people deciding whether to use the
 * product; everyone here already has.
 */
export default function DashboardLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	return (
		<PendingNavProvider
			skeletons={{
				toolbar: <ToolbarSkeleton />,
				organized: <OrganizedLoading />,
				attending: <AttendingLoading />,
				eventHeader: <EventHeaderSkeleton />,
				overview: <OverviewLoading />,
				edit: <EventPageLoading />,
				formBuilder: <FormBuilderLoading />,
				guests: <GuestsLoading />,
				tickets: <TicketsLoading />,
				finance: <FinanceLoading />,
				scan: <ScanLoading />,
				section: <SectionLoading />,
				pass: <PassLoading />,
				pages: {
					goodies: <GoodiesLoading />,
					partners: <PartnersLoading />,
					"sub-events": <SubEventsLoading />,
					"finance/attempts": <AttemptsLoading />,
					"guests/groups": <GroupsLoading />,
					"guests/blocklist": <BlocklistLoading />,
					"tickets/*/design": <TicketDesignLoading />,
					"post-event": <PostEventLoading />,
					"post-event/thank-you": <ThankYouLoading />,
					"post-event/sorry": <SorryLoading />,
					"post-event/photos": <PhotosLoading />,
					"post-event/feedback": <FeedbackLoading />,
					"post-event/certificates": <CertificatesLoading />,
					"post-event/certificates/*/design": <CertificateDesignLoading />,
				},
				orgHead: <OrgHeadSkeleton />,
				orgNew: <OrgNewLoading />,
				org: {
					"": <OrgLoading />,
					finance: <OrgFinanceLoading />,
					email: <OrgEmailLoading />,
					danger: <OrgDangerLoading />,
				},
			}}
		>
			<div className={backdrop.backdrop} aria-hidden="true" />
			<SiteHeader wide />
			<ConfirmAccessProvider>
				<PendingSlot level="dashboard">{children}</PendingSlot>
			</ConfirmAccessProvider>
		</PendingNavProvider>
	);
}
