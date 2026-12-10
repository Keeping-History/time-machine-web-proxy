/**
 * User-Agent sent on every request this server makes to the Wayback Machine.
 *
 * Without it, Node's `fetch` (undici) sends the generic `user-agent: node`.
 * Archive.org's bot filter answered that with a blanket 429 ("suspected
 * abusive bot traffic", code N15) while plain clients from the same IP were
 * served normally. Archive.org asks automated clients to identify themselves
 * with a descriptive User-Agent and a way to reach the operator; this is that
 * identification, not a disguise.
 */
export const WAYBACK_USER_AGENT =
	"TimeMachineWebProxy/1.0 (+https://github.com/Keeping-History/time-machine-web-proxy; 911realtime.org)";
