/**
 * Custom mail: an organization's own SMTP server, as typed in its settings.
 * Checked here for shape only; whether the server answers and takes the
 * login is the web app's to find out (apps/web lib/mail-server.ts), and the
 * login is encrypted there before it is stored.
 *
 * Ports: 465 is TLS from the first byte; 587 and 2525 start plain and must
 * upgrade with STARTTLS (the app refuses a server that won't). Port 25 is
 * not offered: hosting providers block it.
 */

export const MAIL_PORTS = [465, 587, 2525] as const;
export type MailPort = (typeof MAIL_PORTS)[number];

/** As sent from the form. An empty password keeps the saved one. */
export type MailServerInput = {
	host: string;
	port: string;
	username: string;
	password: string;
	fromAddress: string;
};

export type MailServerField = keyof MailServerInput;

export type MailServer = {
	host: string;
	port: MailPort;
	username: string;
	/** Empty when the saved one is kept. */
	password: string;
	fromAddress: string;
};

const HOST_PATTERN =
	/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const ADDRESS_PATTERN = /^[^\s@<>"]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/**
 * A host name, never an IP address: a name is what a provider gives, and an
 * address typed in is most often a way to reach something it shouldn't.
 */
export function readMailServer(
	input: MailServerInput,
	hasSavedPassword: boolean,
):
	| { ok: true; value: MailServer }
	| { ok: false; field: MailServerField; message: string } {
	const host = input.host.trim().toLowerCase().replace(/\.$/, "");
	if (
		host.length < 3 ||
		host.length > 253 ||
		!HOST_PATTERN.test(host) ||
		/^[0-9.]+$/.test(host)
	)
		return {
			ok: false,
			field: "host",
			message: "Enter the server's name, like smtp.gmail.com.",
		};
	const port = Number(input.port.trim());
	if (!(MAIL_PORTS as readonly number[]).includes(port))
		return {
			ok: false,
			field: "port",
			message: "Use port 587 or 465 (2525 if your provider says so).",
		};
	const username = input.username.trim();
	if (username.length < 1 || username.length > 254 || /[\r\n]/.test(username))
		return {
			ok: false,
			field: "username",
			message: "Enter the username the server gave you, often your email.",
		};
	const password = input.password;
	if (password.length > 512 || /[\r\n]/.test(password))
		return {
			ok: false,
			field: "password",
			message:
				"That password can't be right: it's too long or has line breaks.",
		};
	if (password.length === 0 && !hasSavedPassword)
		return { ok: false, field: "password", message: "Enter the password." };
	const fromAddress = input.fromAddress.trim();
	if (fromAddress.length > 254 || !ADDRESS_PATTERN.test(fromAddress))
		return {
			ok: false,
			field: "fromAddress",
			message: "Enter the address emails come from, like tickets@yourclub.com.",
		};
	return {
		ok: true,
		value: { host, port: port as MailPort, username, password, fromAddress },
	};
}
