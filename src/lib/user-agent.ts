import { hostname } from "node:os";

/**
 * Build-time constants injected by esbuild (`--define`, see package.json
 * `build`). Absent under ts-jest and `ts-node`, hence the `typeof` guards.
 */
declare const __APP_VERSION__: string | undefined;
declare const __GIT_SHA__: string | undefined;

const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
const GIT_SHA = typeof __GIT_SHA__ === "string" ? __GIT_SHA__ : "";

/**
 * Product token at the start of the User-Agent. Forks: change this (and
 * USER_AGENT_PROJECT_URL) so your traffic identifies as your own build.
 */
export const USER_AGENT_PRODUCT = "TimeMachineWebProxy";

/** Where an archive operator can find out who runs this client. */
export const USER_AGENT_PROJECT_URL = "https://github.com/Keeping-History/time-machine-web-proxy";

export interface UserAgentParts {
	/** Application version, e.g. package.json `version`. */
	version: string;
	/** Commit the image was built from; shortened to 7 chars. Empty when unknown. */
	commit: string;
	/** Identifies this running instance. In Kubernetes the hostname is the pod name. */
	instance: string;
}

/**
 * `<USER_AGENT_PRODUCT>/<version>[+<sha7>] (+<USER_AGENT_PROJECT_URL>; instance=<instance>)`
 *
 * Each pod names itself, so Wayback (and our own logs) can tell instances and
 * builds apart. The instance is sanitised to User-Agent-safe characters because
 * it is interpolated into a header value.
 */
export function buildWaybackUserAgent({ version, commit, instance }: UserAgentParts): string {
	const build = commit ? `${version}+${commit.slice(0, 7)}` : version;
	const safeInstance = instance.replace(/[^A-Za-z0-9._-]/g, "") || "unknown";
	return `${USER_AGENT_PRODUCT}/${build} (+${USER_AGENT_PROJECT_URL}; instance=${safeInstance})`;
}

/**
 * User-Agent sent on every request this server makes to the Wayback Machine.
 *
 * Without it, Node's `fetch` (undici) sends the generic `user-agent: node`.
 * Archive.org's bot filter answered that with a blanket 429 ("suspected
 * abusive bot traffic", code N15) while plain clients from the same IP were
 * served normally. Computed once per process: version and commit are fixed at
 * build time and the hostname (pod name) does not change while a pod runs.
 */
export const WAYBACK_USER_AGENT = buildWaybackUserAgent({
	version: APP_VERSION,
	commit: GIT_SHA,
	instance: hostname(),
});
