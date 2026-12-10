import { hostname } from "node:os";
import { buildWaybackUserAgent, WAYBACK_USER_AGENT } from "../../src/lib/user-agent";

const PROJECT = "+https://github.com/Keeping-History/time-machine-web-proxy";

describe("buildWaybackUserAgent", () => {
	it("names the version, short commit and instance (pod)", () => {
		expect(
			buildWaybackUserAgent({
				version: "1.4.2",
				commit: "971c6daf2aec929c98729e4826a83ef28a6d5270",
				instance: "time-machine-549f495b77-wjs7q",
			}),
		).toBe(
			`TimeMachineWebProxy/1.4.2+971c6da (${PROJECT}; instance=time-machine-549f495b77-wjs7q)`,
		);
	});

	it("omits the build suffix when the commit is unknown", () => {
		expect(buildWaybackUserAgent({ version: "1.4.2", commit: "", instance: "pod-a" })).toBe(
			`TimeMachineWebProxy/1.4.2 (${PROJECT}; instance=pod-a)`,
		);
	});

	it("gives different pods different User-Agents", () => {
		const base = { version: "1.4.2", commit: "abc1234" };
		expect(buildWaybackUserAgent({ ...base, instance: "pod-a" })).not.toBe(
			buildWaybackUserAgent({ ...base, instance: "pod-b" }),
		);
	});

	it("strips characters that are unsafe in a header value from the instance", () => {
		const ua = buildWaybackUserAgent({ version: "1", commit: "", instance: "pod a;\r\nX-Evil: 1" });
		expect(ua).toBe(`TimeMachineWebProxy/1 (${PROJECT}; instance=podaX-Evil1)`);
		expect(buildWaybackUserAgent({ version: "1", commit: "", instance: "();" })).toContain(
			"instance=unknown",
		);
	});
});

describe("WAYBACK_USER_AGENT", () => {
	it("is built for this process: dev version outside an esbuild bundle, this host as instance", () => {
		expect(WAYBACK_USER_AGENT).toBe(
			buildWaybackUserAgent({ version: "dev", commit: "", instance: hostname() }),
		);
		expect(WAYBACK_USER_AGENT).not.toContain("911realtime");
	});
});
