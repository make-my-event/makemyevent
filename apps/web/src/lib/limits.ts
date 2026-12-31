/**
 * Every limit on what can be written, sent or fetched, in one table. The
 * counting is in rate-limiter.ts; the server asks through rate-limit.ts.
 *
 * A rule allows `count` at once, then refills evenly over `per`: 60 a minute
 * is up to 60 together and one more each second after. Every rule of a limit
 * must allow a call, and a refused call counts against none of them.
 *
 * `by` says whose allowance it is:
 *   user   the signed-in person
 *   ip     the network the request came from. Several times a person's, since
 *          a campus or a venue's Wi-Fi is one address for everyone on it.
 *   email  the address a message goes to
 *   site   everyone together: a ceiling on cost
 *
 * `withoutRedis` says what happens while the shared counts can't be reached:
 *   local   this server instance counts on its own, so work goes on under a
 *           looser limit (the door must never stop for an outage)
 *   refuse  nothing happens until they can be: for what costs money and can't
 *           be taken back
 */

export type Subject = "user" | "ip" | "email" | "site";

export type Rule = {
	readonly by: Subject;
	readonly count: number;
	/** Seconds. */
	readonly per: number;
};

export type Limit = {
	readonly rules: readonly Rule[];
	readonly withoutRedis: "local" | "refuse";
	/** What happened, said to the person; how long to wait is added. */
	readonly says: string;
};

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const LIMITS = {
	/** Each sends an email, to an address anyone can type. */
	"signin.email": {
		rules: [
			{ by: "email", count: 5, per: HOUR },
			{ by: "ip", count: 60, per: 10 * MINUTE },
			{ by: "ip", count: 300, per: DAY },
		],
		withoutRedis: "local",
		says: "Too many sign-in links asked for.",
	},
	"signin.google": {
		rules: [{ by: "ip", count: 120, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many sign-in attempts.",
	},
	/** Coming back with a code or a link's token, each checked by Supabase. */
	"signin.finish": {
		rules: [{ by: "ip", count: 120, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many sign-in attempts.",
	},
	/** Each sends an email to our own inbox, from a form anyone can open. */
	"contact.send": {
		rules: [
			{ by: "email", count: 3, per: HOUR },
			{ by: "ip", count: 10, per: HOUR },
			{ by: "ip", count: 30, per: DAY },
			{ by: "site", count: 300, per: DAY },
		],
		withoutRedis: "local",
		says: "Too many messages sent just now.",
	},
	/**
	 * Registering on an event's public page: a form anyone can open, which
	 * takes a place and emails a pass to the address typed. The pass itself
	 * is also counted per inbox (passes.recipient). A venue's Wi-Fi is one
	 * network for a crowd registering at the door, and a mobile carrier puts
	 * many phones behind one address, so the network's is wide: at 60, a
	 * launch-rush test refused real-looking guests sharing one address
	 * (quality/k6/event-rush.js). The bot check, the inbox and the site cap
	 * still hold back abuse.
	 */
	"event.register": {
		rules: [
			{ by: "email", count: 5, per: HOUR },
			{ by: "ip", count: 300, per: 10 * MINUTE },
			{ by: "site", count: 20_000, per: HOUR },
		],
		withoutRedis: "local",
		says: "Too many registrations from here just now.",
	},
	/**
	 * Starting a payment on the event page. Each start reaches Cashfree, so
	 * it is limited per inbox and per network, like registering. A second
	 * start for the same email resumes its order rather than making another,
	 * but still counts here.
	 */
	"event.checkout": {
		rules: [
			{ by: "email", count: 10, per: HOUR },
			{ by: "ip", count: 30, per: 10 * MINUTE },
			{ by: "site", count: 10_000, per: HOUR },
		],
		withoutRedis: "local",
		says: "Too many payments started from here just now.",
	},
	/**
	 * Cashfree's webhooks, before their signature is checked: wide enough for
	 * any real burst of payments, narrow enough that a flood of forgeries
	 * can't keep the server busy. A refused one is retried by Cashfree.
	 */
	"cashfree.webhook": {
		rules: [{ by: "ip", count: 1_200, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many webhooks from this network.",
	},
	/**
	 * Resend's bounce and spam webhooks, before their signature is checked:
	 * as wide as Cashfree's. A refused one is retried by Resend.
	 */
	"resend.webhook": {
		rules: [{ by: "ip", count: 1_200, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many webhooks from this network.",
	},
	/**
	 * QStash's scheduled payment checks, before their signature is checked.
	 * QStash calls from a handful of addresses: wide enough for every open
	 * order, narrow enough that forgeries can't keep the server busy.
	 */
	"waitlist.due": {
		rules: [{ by: "ip", count: 1_200, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many waiting-list checks from this network.",
	},
	/**
	 * QStash's calls to send certificates, before their signature is
	 * checked: one per certificate as its time comes, and one every 30
	 * seconds while a large send continues.
	 */
	"certificates.run": {
		rules: [{ by: "ip", count: 1_200, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many certificate runs from this network.",
	},
	/** The thank-you and sorry email job, as certificates.run. */
	"event-mail.run": {
		rules: [{ by: "ip", count: 1_200, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many event email runs from this network.",
	},
	/**
	 * A guest unsubscribing from an event's optional emails, from the link
	 * in one or their mail app's own button. Signed links only, so this only
	 * keeps a flood of forgeries off the database.
	 */
	/**
	 * A guest saving their rating from the thank-you email's link. One guest
	 * saves once or twice; this keeps forged links off the database.
	 */
	/**
	 * A guest asking for a place to upload a file to a form's file question.
	 * One form has a few file questions and a guest may replace a file a few
	 * times; a crowd at the door shares a network, so the network's is wide.
	 * A file counts for nothing until its registration is made, and loose
	 * ones are deleted after a day.
	 */
	"form.upload": {
		rules: [
			{ by: "ip", count: 60, per: 10 * MINUTE },
			{ by: "ip", count: 300, per: DAY },
			{ by: "site", count: 20_000, per: HOUR },
		],
		withoutRedis: "local",
		says: "Too many uploads from here just now.",
	},
	/**
	 * Opening a guest's file: the team from the guest panel, a guest from
	 * their ticket page. Each makes a short-lived download link.
	 */
	"form.file_open": {
		rules: [
			{ by: "ip", count: 300, per: 10 * MINUTE },
			{ by: "site", count: 20_000, per: HOUR },
		],
		withoutRedis: "local",
		says: "Too many files opened from here just now.",
	},
	/** Checking an uploaded file: once per upload, read back from storage. */
	"form.upload_check": {
		rules: [
			{ by: "ip", count: 120, per: 10 * MINUTE },
			{ by: "site", count: 20_000, per: HOUR },
		],
		withoutRedis: "local",
		says: "Too many uploads from here just now.",
	},
	"feedback.save": {
		rules: [{ by: "ip", count: 60, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many answers from this network. Try again in a few minutes.",
	},
	unsubscribe: {
		rules: [{ by: "ip", count: 120, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many unsubscribes from this network.",
	},
	/**
	 * The nightly retention job, before QStash's signature is checked: one
	 * call a night, so a handful is plenty and forgeries get nowhere.
	 */
	"retention.run": {
		rules: [{ by: "ip", count: 30, per: HOUR }],
		withoutRedis: "local",
		says: "Too many retention runs from this network.",
	},
	/**
	 * The settlement sweep (app/api/payments/settlements), before QStash's
	 * signature is checked: a few calls a day, so a handful is plenty.
	 */
	"settlements.run": {
		rules: [{ by: "ip", count: 30, per: HOUR }],
		withoutRedis: "local",
		says: "Too many settlement runs from this network.",
	},
	"waitlist.offer_email": {
		rules: [
			{ by: "email", count: 10, per: DAY },
			{ by: "site", count: 2000, per: HOUR },
		],
		withoutRedis: "local",
		says: "Too many offer emails right now.",
	},
	"guest.self_cancel": {
		rules: [
			{ by: "ip", count: 20, per: 10 * MINUTE },
			{ by: "site", count: 2000, per: HOUR },
		],
		withoutRedis: "refuse",
		says: "Too many tries. Wait a few minutes and try again.",
	},
	"guest.cancel_email": {
		rules: [
			{ by: "email", count: 10, per: DAY },
			{ by: "site", count: 2000, per: HOUR },
		],
		withoutRedis: "local",
		says: "Too many emails right now.",
	},
	/** Emails about an application, to one inbox: received, rejected, and
	 * the reminder sent when someone applies again with that email. */
	"application.email": {
		rules: [
			{ by: "email", count: 10, per: DAY },
			{ by: "site", count: 2000, per: HOUR },
		],
		withoutRedis: "local",
		says: "Too many emails right now.",
	},
	/** Changing a rejected application's answers, from the ticket page. */
	"guest.resubmit": {
		rules: [
			{ by: "ip", count: 20, per: 10 * MINUTE },
			{ by: "site", count: 2000, per: HOUR },
		],
		withoutRedis: "refuse",
		says: "Too many tries. Wait a few minutes and try again.",
	},
	/** Starting or taking back a transfer, from the ticket page. */
	"guest.transfer": {
		rules: [
			{ by: "ip", count: 20, per: 10 * MINUTE },
			{ by: "site", count: 2000, per: HOUR },
		],
		withoutRedis: "refuse",
		says: "Too many tries. Wait a few minutes and try again.",
	},
	/**
	 * What one inbox can be sent transfer offers: a holder can't use it to
	 * flood someone, whichever tickets they hold.
	 */
	"guest.transfer_email": {
		rules: [
			{ by: "email", count: 5, per: DAY },
			{ by: "site", count: 2000, per: HOUR },
		],
		withoutRedis: "refuse",
		says: "That address has been sent too many tickets today. Try again tomorrow.",
	},
	/** Accepting a transfer, from its emailed link. */
	"transfer.accept": {
		rules: [
			{ by: "ip", count: 30, per: 10 * MINUTE },
			{ by: "site", count: 2000, per: HOUR },
		],
		withoutRedis: "refuse",
		says: "Too many tries. Wait a few minutes and try again.",
	},
	"waitlist.claim": {
		rules: [
			{ by: "ip", count: 30, per: 10 * MINUTE },
			{ by: "site", count: 2000, per: HOUR },
		],
		withoutRedis: "refuse",
		says: "Too many tries. Wait a few minutes and try again.",
	},
	"payments.sync": {
		rules: [{ by: "ip", count: 1_200, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many payment checks from this network.",
	},
	"event.create": {
		rules: [
			{ by: "user", count: 20, per: HOUR },
			{ by: "ip", count: 100, per: HOUR },
		],
		withoutRedis: "local",
		says: "You’ve created a lot of events just now.",
	},
	/** A handle claims a public address, so few a day: no squatting runs. */
	"org.create": {
		rules: [
			{ by: "user", count: 5, per: HOUR },
			{ by: "user", count: 10, per: DAY },
			{ by: "ip", count: 60, per: HOUR },
		],
		withoutRedis: "local",
		says: "You’ve created a lot of organizations just now.",
	},
	/** Saving the profile in settings; it may carry a logo. */
	"org.update": {
		rules: [
			{ by: "user", count: 30, per: 10 * MINUTE },
			{ by: "ip", count: 300, per: 10 * MINUTE },
		],
		withoutRedis: "local",
		says: "You’re saving changes too fast.",
	},
	/** "Is this handle free?" while someone types; a read, but anyone can ask. */
	"org.handle": {
		rules: [
			{ by: "user", count: 60, per: MINUTE },
			{ by: "ip", count: 600, per: MINUTE },
		],
		withoutRedis: "local",
		says: "Too many address checks.",
	},
	/** Saving, editing, removing: one person working quickly. */
	"event.write": {
		rules: [
			{ by: "user", count: 120, per: MINUTE },
			{ by: "ip", count: 1200, per: MINUTE },
		],
		withoutRedis: "local",
		says: "You’re making changes too fast.",
	},
	/** Asked as the host types. */
	"event.address": {
		rules: [
			{ by: "user", count: 60, per: MINUTE },
			{ by: "ip", count: 600, per: MINUTE },
		],
		withoutRedis: "local",
		says: "You’re checking addresses too fast.",
	},
	"event.media": {
		rules: [
			{ by: "user", count: 30, per: 10 * MINUTE },
			{ by: "ip", count: 300, per: 10 * MINUTE },
		],
		withoutRedis: "local",
		says: "You’ve uploaded a lot of images just now.",
	},
	/** Co-hosts: organizations found by name as the host types. */
	"cohost.search": {
		rules: [
			{ by: "user", count: 60, per: MINUTE },
			{ by: "ip", count: 600, per: MINUTE },
		],
		withoutRedis: "local",
		says: "You’re searching too fast.",
	},
	/**
	 * Co-hosts: each invitation emails the organization's owner and admins,
	 * so it is counted like the team's emails, and none goes while the counts
	 * can't be reached.
	 */
	"cohost.invite": {
		rules: [
			{ by: "user", count: 30, per: HOUR },
			{ by: "site", count: 1000, per: HOUR },
		],
		withoutRedis: "refuse",
		says: "You’ve invited a lot of organizations just now.",
	},
	/** An invitation is a row and a name shown to the invited person. */
	"team.add": {
		rules: [
			{ by: "user", count: 60, per: HOUR },
			{ by: "ip", count: 300, per: HOUR },
		],
		withoutRedis: "local",
		says: "You’ve added a lot of people just now.",
	},
	/**
	 * The email telling someone they were added to a team. It goes to an
	 * address the adder typed, so it is counted per inbox, and nothing is
	 * sent while the counts can't be reached.
	 */
	"team.invite_email": {
		rules: [
			{ by: "email", count: 5, per: DAY },
			{ by: "user", count: 60, per: HOUR },
			{ by: "site", count: 1000, per: HOUR },
		],
		withoutRedis: "refuse",
		says: "Too many invitation emails just now.",
	},
	/**
	 * The email inviting someone to an invite-only ticket: as the team's,
	 * counted per inbox, and nothing sent while the counts can't be reached.
	 */
	"ticket.invite_email": {
		rules: [
			{ by: "email", count: 5, per: DAY },
			{ by: "user", count: 300, per: HOUR },
			{ by: "site", count: 2000, per: HOUR },
		],
		withoutRedis: "refuse",
		says: "Too many invitation emails just now.",
	},
	/**
	 * An access code or share link tried on an event page. Codes are short
	 * enough to guess at speed, so a network gets a few dozen tries, and
	 * none while the counts can't be reached.
	 */
	"event.invite_check": {
		rules: [
			{ by: "ip", count: 30, per: 10 * MINUTE },
			{ by: "site", count: 5000, per: 10 * MINUTE },
		],
		withoutRedis: "refuse",
		says: "Too many codes tried. Wait a little, then try again.",
	},
	/** A call may carry up to 200 guests, and a whole door team shares one Wi-Fi. */
	"guest.check_in": {
		rules: [
			{ by: "user", count: 300, per: MINUTE },
			{ by: "ip", count: 6000, per: MINUTE },
		],
		withoutRedis: "local",
		says: "You’re checking in too fast.",
	},
	/** Reads a whole file, or fetches it from Google. */
	"guest.import_preview": {
		rules: [
			{ by: "user", count: 30, per: 10 * MINUTE },
			{ by: "ip", count: 300, per: 10 * MINUTE },
		],
		withoutRedis: "local",
		says: "You’ve previewed a lot of imports just now.",
	},
	/** Form Builder → Import questions: fetches a Google Sheet. */
	"form.import_sheet": {
		rules: [
			{ by: "user", count: 30, per: 10 * MINUTE },
			{ by: "ip", count: 300, per: 10 * MINUTE },
		],
		withoutRedis: "local",
		says: "You’ve read a lot of sheets just now.",
	},
	"guest.import": {
		rules: [
			{ by: "user", count: 20, per: HOUR },
			{ by: "ip", count: 200, per: HOUR },
		],
		withoutRedis: "local",
		says: "You’ve imported a lot of files just now.",
	},
	/** Post Event → Feedback's CSV download, as the guest list's. */
	"feedback.export": {
		rules: [
			{ by: "user", count: 20, per: HOUR },
			{ by: "ip", count: 200, per: HOUR },
		],
		withoutRedis: "local",
		says: "Too many downloads. Try again in a few minutes.",
	},
	"guest.export": {
		rules: [
			{ by: "user", count: 20, per: HOUR },
			{ by: "ip", count: 200, per: HOUR },
		],
		withoutRedis: "local",
		says: "You’ve downloaded a lot of guest lists just now.",
	},
	"finance.export": {
		rules: [
			{ by: "user", count: 20, per: HOUR },
			{ by: "ip", count: 200, per: HOUR },
		],
		withoutRedis: "local",
		says: "You’ve downloaded a lot of transaction lists just now.",
	},
	"payout.save": {
		rules: [
			{ by: "user", count: 10, per: HOUR },
			{ by: "ip", count: 50, per: HOUR },
		],
		withoutRedis: "local",
		says: "You’ve changed payout details a lot just now. Try again in an hour.",
	},
	/** Each logs in to a server the organizer named: a cost to it and to us. */
	"mail.server_save": {
		rules: [
			{ by: "user", count: 10, per: 10 * MINUTE },
			{ by: "user", count: 40, per: DAY },
			{ by: "site", count: 500, per: HOUR },
		],
		withoutRedis: "local",
		says: "You’ve tried the mail settings a lot just now.",
	},
	/** A test email, to the person asking, through their own server. */
	"mail.server_test": {
		rules: [
			{ by: "user", count: 5, per: HOUR },
			{ by: "email", count: 10, per: DAY },
		],
		withoutRedis: "local",
		says: "Enough test emails for now.",
	},
	"withdrawal.request": {
		rules: [
			{ by: "user", count: 10, per: HOUR },
			{ by: "ip", count: 50, per: HOUR },
		],
		withoutRedis: "local",
		says: "You’ve asked to withdraw a lot just now. Try again in an hour.",
	},
	"refund.request": {
		rules: [
			{ by: "user", count: 30, per: HOUR },
			{ by: "ip", count: 100, per: HOUR },
		],
		withoutRedis: "local",
		says: "You’ve asked for a lot of refunds just now. Try again in an hour.",
	},
	"withdrawal.admin": {
		rules: [{ by: "user", count: 120, per: HOUR }],
		withoutRedis: "local",
		says: "Too many changes just now. Try again shortly.",
	},
	// Verifying organizations for the invite email limit (/admin/mail).
	"mail.admin": {
		rules: [{ by: "user", count: 120, per: HOUR }],
		withoutRedis: "local",
		says: "Too many changes just now. Try again shortly.",
	},
	/** Setting up groups, evening out, starting over, moving a guest. */
	"guest.groups": {
		rules: [
			{ by: "user", count: 60, per: 10 * MINUTE },
			{ by: "ip", count: 600, per: 10 * MINUTE },
		],
		withoutRedis: "local",
		says: "You’re changing groups too fast. Try again shortly.",
	},
	"guest.block": {
		rules: [
			{ by: "user", count: 60, per: 10 * MINUTE },
			{ by: "ip", count: 600, per: 10 * MINUTE },
		],
		withoutRedis: "local",
		says: "You’re changing the blocklist too fast.",
	},
	/**
	 * A test certificate, emailed to the organizer: a handful while they get
	 * the design right.
	 */
	"certificates.test": {
		rules: [
			{ by: "user", count: 20, per: HOUR },
			{ by: "site", count: 1_000, per: DAY },
		],
		withoutRedis: "refuse",
		says: "Too many test certificates. Try again in a while.",
	},
	/** Certificates emailed again or reissued, by hand, one at a time. */
	"certificates.resend": {
		rules: [
			{ by: "user", count: 300, per: HOUR },
			{ by: "site", count: 5_000, per: DAY },
		],
		withoutRedis: "refuse",
		says: "Too many certificates emailed again right now.",
	},
	/** A thank-you or sorry email, sent to the organizer alone. */
	"event-mail.test": {
		rules: [
			{ by: "user", count: 20, per: HOUR },
			{ by: "site", count: 1_000, per: DAY },
		],
		withoutRedis: "refuse",
		says: "Too many test emails. Try again in a while.",
	},
	/** Turning an email on, scheduling it, Send now, or turning it off. */
	"event-mail.send": {
		rules: [
			{ by: "user", count: 60, per: HOUR },
			{ by: "site", count: 5_000, per: DAY },
		],
		withoutRedis: "refuse",
		says: "Too many changes to when emails go. Try again in a while.",
	},
	/** A guest asking for the name on their certificate to be corrected. */
	"certificates.name_ask": {
		rules: [
			{ by: "user", count: 10, per: HOUR },
			{ by: "site", count: 2_000, per: DAY },
		],
		withoutRedis: "refuse",
		says: "Too many name fixes asked for. Try again in a while.",
	},
	/** Counted in emails. One import of 2,000 fits; the site's is the bill's ceiling. */
	"passes.send": {
		rules: [
			{ by: "user", count: 3000, per: HOUR },
			{ by: "ip", count: 6000, per: HOUR },
			{ by: "site", count: 10_000, per: DAY },
		],
		withoutRedis: "refuse",
		says: "Too many passes are being emailed right now.",
	},
	/**
	 * Opening a certificate from its link, and the page noting the guest saw
	 * it. Shared around after an event, so the allowance is wide; it stops
	 * one network trying link after link.
	 */
	"certificate.view": {
		rules: [{ by: "ip", count: 300, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many certificates opened from this network.",
	},
	/**
	 * Opening a ticket from its emailed link. A venue's Wi-Fi is one network
	 * for everyone at the door, so the allowance is wide; it stops one network
	 * trying link after link.
	 */
	"ticket.view": {
		rules: [{ by: "ip", count: 300, per: 10 * MINUTE }],
		withoutRedis: "local",
		says: "Too many tickets opened from this network.",
	},
	/** However many events, hosts or resends: what one inbox can be sent. */
	"passes.recipient": {
		rules: [{ by: "email", count: 10, per: DAY }],
		withoutRedis: "refuse",
		says: "This address has been emailed too often.",
	},
	/**
	 * A code from the authenticator, or a recovery code. The database also
	 * allows each person five tries in fifteen minutes (app.count_two_step_try);
	 * this keeps one network from trying many people's.
	 */
	"two_step.code": {
		rules: [
			{ by: "user", count: 10, per: 15 * MINUTE },
			{ by: "ip", count: 60, per: 15 * MINUTE },
		],
		withoutRedis: "local",
		says: "Too many codes tried.",
	},
	/**
	 * Deleting one's own account: it can't be undone, so nothing happens
	 * while the counts can't be reached.
	 */
	"account.delete": {
		rules: [
			{ by: "user", count: 5, per: HOUR },
			{ by: "ip", count: 20, per: HOUR },
		],
		withoutRedis: "refuse",
		says: "Too many tries to delete an account.",
	},
	/** Starting an authenticator, new recovery codes, turning off, signing devices out. */
	"two_step.change": {
		rules: [
			{ by: "user", count: 20, per: HOUR },
			{ by: "ip", count: 100, per: HOUR },
		],
		withoutRedis: "local",
		says: "Too many changes to sign-in.",
	},
	/** Photon is a free, shared service, and sees only our servers. */
	geocode: {
		rules: [
			{ by: "user", count: 20, per: 10 },
			{ by: "ip", count: 100, per: 10 },
			{ by: "site", count: 200, per: 10 },
		],
		withoutRedis: "local",
		says: "Searching too fast.",
	},
} as const satisfies Record<string, Limit>;

export type LimitName = keyof typeof LIMITS;

/** "40 seconds", "3 minutes", "2 hours": never less than the real wait. */
export function waitText(seconds: number): string {
	const unit = (n: number, name: string) => `${n} ${name}${n === 1 ? "" : "s"}`;
	if (seconds < MINUTE) return unit(Math.max(1, Math.ceil(seconds)), "second");
	if (seconds < HOUR) return unit(Math.ceil(seconds / MINUTE), "minute");
	return unit(Math.ceil(seconds / HOUR), "hour");
}
