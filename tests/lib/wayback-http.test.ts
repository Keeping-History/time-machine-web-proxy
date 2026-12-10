// Tests for src/lib/wayback-http.ts against a real local HTTP server, so the
// assertions see exactly what goes over the wire.

import http from "node:http";
import type { AddressInfo } from "node:net";
import { MAX_REDIRECTS, waybackGet } from "../../src/lib/wayback-http";

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

let server: http.Server;
let base: string;
let handler: Handler;
/** Raw request headers (lower-cased names, in wire order) per request. */
let seen: { url: string; headerNames: string[]; headers: http.IncomingHttpHeaders }[];

beforeAll(async () => {
	server = http.createServer((req, res) => {
		seen.push({
			url: req.url ?? "",
			headerNames: req.rawHeaders.filter((_, i) => i % 2 === 0).map((h) => h.toLowerCase()),
			headers: req.headers,
		});
		handler(req, res);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
	seen = [];
});

const HEADERS = { "user-agent": "TestAgent/1.0 (+https://example.test)", accept: "*/*" };

async function readBody(body: NodeJS.ReadableStream): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of body) chunks.push(Buffer.from(chunk as Buffer));
	return Buffer.concat(chunks).toString("utf-8");
}

describe("waybackGet", () => {
	it("sends only the given headers — none of fetch()'s defaults", async () => {
		handler = (_req, res) => res.end("ok");
		const res = await waybackGet(`${base}/x`, {
			headers: HEADERS,
			signal: AbortSignal.timeout(5000),
		});
		await readBody(res.body);

		expect(seen).toHaveLength(1);
		expect(seen[0].headerNames.sort()).toEqual(["accept", "connection", "host", "user-agent"]);
		expect(seen[0].headers["user-agent"]).toBe(HEADERS["user-agent"]);
		expect(seen[0].headers.accept).toBe("*/*");
		expect(seen[0].headers["sec-fetch-mode"]).toBeUndefined();
		expect(seen[0].headers["accept-language"]).toBeUndefined();
		expect(seen[0].headers["accept-encoding"]).toBeUndefined();
	});

	it("returns status, headers and body of a non-redirect response", async () => {
		handler = (_req, res) => {
			res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			res.end("<html>hi</html>");
		};
		const res = await waybackGet(`${base}/page`, {
			headers: HEADERS,
			signal: AbortSignal.timeout(5000),
		});
		expect(res.status).toBe(200);
		expect(res.url).toBe(`${base}/page`);
		expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
		expect(res.headers.get("x-missing")).toBeNull();
		expect(await readBody(res.body)).toBe("<html>hi</html>");
	});

	it("follows absolute and relative redirects, resending the same headers, and reports the final URL", async () => {
		handler = (req, res) => {
			if (req.url === "/web/20010911000000id_/http://a.test/") {
				res.writeHead(302, { location: `${base}/web/20010912000000id_/http://a.test/` });
				res.end("moved");
			} else if (req.url === "/web/20010912000000id_/http://a.test/") {
				res.writeHead(301, { location: "/web/20010913000000id_/http://a.test/" });
				res.end();
			} else {
				res.end("final");
			}
		};
		const res = await waybackGet(`${base}/web/20010911000000id_/http://a.test/`, {
			headers: HEADERS,
			signal: AbortSignal.timeout(5000),
		});
		expect(res.status).toBe(200);
		expect(res.url).toBe(`${base}/web/20010913000000id_/http://a.test/`);
		expect(await readBody(res.body)).toBe("final");
		expect(seen.map((s) => s.url)).toEqual([
			"/web/20010911000000id_/http://a.test/",
			"/web/20010912000000id_/http://a.test/",
			"/web/20010913000000id_/http://a.test/",
		]);
		for (const s of seen) {
			expect(s.headerNames.sort()).toEqual(["accept", "connection", "host", "user-agent"]);
		}
	});

	it("returns a 3xx with no Location as-is", async () => {
		handler = (_req, res) => {
			res.writeHead(304);
			res.end();
		};
		const res = await waybackGet(`${base}/x`, {
			headers: HEADERS,
			signal: AbortSignal.timeout(5000),
		});
		expect(res.status).toBe(304);
		expect(seen).toHaveLength(1);
	});

	it(`throws after ${MAX_REDIRECTS} redirects`, async () => {
		let n = 0;
		handler = (_req, res) => {
			n++;
			res.writeHead(302, { location: `/hop/${n}` });
			res.end();
		};
		await expect(
			waybackGet(`${base}/hop/0`, { headers: HEADERS, signal: AbortSignal.timeout(5000) }),
		).rejects.toThrow(/redirect count exceeded/);
		expect(seen).toHaveLength(MAX_REDIRECTS + 1);
	});

	it("rejects when the signal times out", async () => {
		handler = () => {
			/* never respond */
		};
		await expect(
			waybackGet(`${base}/slow`, { headers: HEADERS, signal: AbortSignal.timeout(100) }),
		).rejects.toBeDefined();
	});
});
