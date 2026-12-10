import type { IncomingHttpHeaders } from "node:http";
import type { Readable } from "node:stream";
import { request } from "undici";

/**
 * Minimal GET for web.archive.org.
 *
 * Why not `fetch()`: the WHATWG fetch spec makes undici add its own headers to
 * every request — `accept-language: *`, `sec-fetch-mode: cors` and
 * `accept-encoding: gzip, deflate` — and `sec-fetch-mode` cannot be removed.
 * That header set is identical for every Node app that calls `fetch()`, so
 * Wayback cannot tell one deployment from another and answers it with
 * "429 suspected abusive bot traffic", while the same IP and User-Agent sent
 * with only the headers below is served normally. `request()` sends exactly
 * the headers it is given (plus `host` and `connection`), like curl does.
 *
 * `request()` uses the process-wide dispatcher, so the outbound proxy rotator
 * (or the direct HTTP/2-capable Agent) installed by `installOutboundProxy`
 * still applies. It neither follows redirects nor decompresses bodies: we
 * follow `Location` ourselves, and send no `accept-encoding`, so bodies come
 * back uncompressed.
 */

/** Statuses whose `Location` is followed. The method stays GET throughout. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Same limit `fetch()` applies with `redirect: "follow"`. */
export const MAX_REDIRECTS = 20;

export interface WaybackResponse {
	status: number;
	/** URL of the final response, after any redirects. */
	url: string;
	headers: { get(name: string): string | null };
	body: Readable;
}

export interface WaybackGetOptions {
	headers: Record<string, string>;
	signal: AbortSignal;
}

export type WaybackGet = (url: string, opts: WaybackGetOptions) => Promise<WaybackResponse>;

function headerGetter(headers: IncomingHttpHeaders): WaybackResponse["headers"] {
	return {
		get(name: string): string | null {
			const value = headers[name.toLowerCase()];
			if (value === undefined) return null;
			return Array.isArray(value) ? value.join(", ") : value;
		},
	};
}

export const waybackGet: WaybackGet = async (url, { headers, signal }) => {
	let current = url;
	for (let redirects = 0; ; redirects++) {
		const res = await request(current, { method: "GET", headers, signal });
		const location = res.headers.location;
		if (!REDIRECT_STATUSES.has(res.statusCode) || typeof location !== "string") {
			return {
				status: res.statusCode,
				url: current,
				headers: headerGetter(res.headers),
				body: res.body,
			};
		}
		// Drain the redirect's body so the connection can be reused.
		await res.body.dump().catch(() => {});
		if (redirects >= MAX_REDIRECTS) {
			throw new Error(`redirect count exceeded (${MAX_REDIRECTS})`);
		}
		current = new URL(location, current).toString();
	}
};
