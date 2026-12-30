/**
 * POSTs a form and reports how much of it has gone, which fetch cannot do
 * yet: XMLHttpRequest's upload events are still the web's one way to see
 * an upload's progress. Same origin, so the session cookie goes with it
 * exactly as with fetch.
 *
 * `onProgress` gets the share sent, 0 to 1. Resolves with the status and
 * the parsed JSON body (an empty object when there is none); rejects only
 * when the request never completes (offline, connection lost).
 */
export function postWithProgress(
	url: string,
	body: FormData,
	onProgress: (share: number) => void,
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
	return new Promise((resolve, reject) => {
		const request = new XMLHttpRequest();
		request.open("POST", url);
		request.upload.onprogress = (event) => {
			if (event.lengthComputable) onProgress(event.loaded / event.total);
		};
		request.onload = () => {
			let json: Record<string, unknown> = {};
			try {
				const parsed: unknown = JSON.parse(request.responseText);
				if (parsed && typeof parsed === "object")
					json = parsed as Record<string, unknown>;
			} catch {
				// Not JSON: the caller's own fallback message stands.
			}
			resolve({
				ok: request.status >= 200 && request.status < 300,
				status: request.status,
				json,
			});
		};
		request.onerror = () => reject(new Error("upload failed"));
		request.onabort = () => reject(new Error("upload aborted"));
		request.send(body);
	});
}

/**
 * PUTs one file to an address (a one-time storage upload address) and
 * reports how much has gone, 0 to 1. Resolves with whether it was stored;
 * rejects only when the request never completes. No cookies go with it:
 * the address carries its own one-time token.
 */
export function putWithProgress(
	url: string,
	file: File,
	onProgress: (share: number) => void,
	signal?: AbortSignal,
): Promise<boolean> {
	return new Promise((resolve, reject) => {
		const request = new XMLHttpRequest();
		request.open("PUT", url);
		request.setRequestHeader("Content-Type", file.type);
		request.setRequestHeader("x-upsert", "false");
		request.upload.onprogress = (event) => {
			if (event.lengthComputable) onProgress(event.loaded / event.total);
		};
		request.onload = () =>
			resolve(request.status >= 200 && request.status < 300);
		request.onerror = () => reject(new Error("upload failed"));
		request.onabort = () => reject(new Error("upload aborted"));
		signal?.addEventListener("abort", () => request.abort());
		request.send(file);
	});
}
