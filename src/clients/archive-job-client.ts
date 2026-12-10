import { createHash } from "node:crypto";
import type { Queue, QueueEvents } from "bullmq";
import type pino from "pino";
import { isJobProgress, type JobProgress } from "../models/job-progress";
import type { CrawlMeta, DomainCrawlJob, ExactUrlJob } from "../queue/jobs";

/**
 * Deterministic job IDs for in-flight dedup. Two concurrent foreground
 * requests for the same (url, time) share one BullMQ job; the second
 * caller's `waitUntilFinished` subscribes to the same execution.
 *
 * Custom jobIds must NOT be purely numeric (BullMQ throws
 * "Custom Id cannot be integers"), so the "e-" / "c-" prefix is load-bearing.
 */
const exactJobId = (url: string, time: string): string =>
	`e-${createHash("sha256").update(`${url}|${time}`).digest("hex").slice(0, 16)}`;

const crawlJobId = (host: string, time: string): string =>
	`c-${createHash("sha256").update(`${host}|${time}`).digest("hex").slice(0, 16)}`;

/**
 * Retry and retention policy for archive jobs, from Config (JOB_ATTEMPTS,
 * JOB_BACKOFF_DELAY_MS, JOB_WAIT_TIMEOUT_MS, JOB_KEEP_*).
 *
 * With the defaults (3 attempts, 2000ms exponential backoff) the waits between
 * attempts total 0+2+4 = 6s; with each Wayback attempt capped at ~60s the
 * worst case is 3*60 + 6 = 186s, inside the 200s `waitTimeoutMs`. Raise
 * `waitTimeoutMs` if you raise the other two.
 */
export interface JobSettings {
	attempts: number;
	backoffDelayMs: number;
	/** Wall-clock timeout for a foreground caller's `waitUntilFinished`. */
	waitTimeoutMs: number;
	keepCompletedCount: number;
	keepCompletedAgeSeconds: number;
	keepFailedCount: number;
}

/**
 * Shared job options for all queue types (exact, crawl, chunk).
 *
 * `removeOnComplete` uses AGE-based retention alongside count to prevent the
 * `waitUntilFinished` hang race: with count-only retention, a successful job
 * purged from the ring buffer before the second caller subscribes leaves
 * `waitUntilFinished` hanging until timeout. The age floor (default 1h) keeps
 * recent completions. Source: BullMQ issue #85.
 */
function buildBaseJobOpts(s: JobSettings) {
	return {
		attempts: s.attempts,
		backoff: { type: "exponential" as const, delay: s.backoffDelayMs },
		removeOnComplete: { count: s.keepCompletedCount, age: s.keepCompletedAgeSeconds },
		removeOnFail: s.keepFailedCount,
	} as const;
}

/**
 * Top priority for real-time (foreground) exact jobs. BullMQ orders by
 * lower-number-first, so 1 is the highest assignable priority. Crawl-derived
 * exact jobs get a configurable, numerically-higher (lower) priority so a
 * crawl backlog cannot starve live requests.
 */
const FOREGROUND_PRIORITY = 1;

export type JobProgressListener = (progress: JobProgress) => void;

/**
 * Narrow port that ProxyService depends on. The concrete BullMQ-backed
 * implementation below satisfies this shape, and Dependencies (TASK-010)
 * can swap in a real or stub instance without breaking ProxyService.
 */
export interface ArchiveJobClientPort {
	enqueueExactAndWait(url: string, time: string, onProgress?: JobProgressListener): Promise<void>;
	enqueueExact(url: string, time: string, crawl?: CrawlMeta): Promise<void>;
	enqueueDomainCrawl(host: string, time: string): Promise<void>;
}

/**
 * BullMQ producer for archive jobs.
 *
 * - `enqueueExactAndWait` is BLOCKING — caller awaits the foreground
 *   download via `QueueEvents.waitUntilFinished`. An optional `onProgress`
 *   callback receives JobProgress payloads as the worker advances through
 *   stages (picked_up → availability_start → resolved → download_start →
 *   download_file* → download_done).
 * - `enqueueDomainCrawl` is FIRE-AND-FORGET — caller does not await
 *   completion; suppressed entirely when `domainCrawlEnabled` is false.
 *   Crawl progress is still emitted by the worker (visible in Bull Board /
 *   server logs) but no per-call callback is exposed because there's no
 *   foreground waiter to forward to.
 *
 * SSRF policy: this is the transport/producer layer. It does NOT enforce
 * URL policy. The caller (TimeMachineService.validateTargetUrl) is
 * responsible for rejecting private/internal hosts and disallowed
 * protocols BEFORE the URL ever reaches this client.
 */
export class ArchiveJobClient implements ArchiveJobClientPort {
	constructor(
		private readonly exactQueue: Queue<ExactUrlJob>,
		private readonly crawlQueue: Queue<DomainCrawlJob>,
		private readonly exactEvents: QueueEvents,
		private readonly logger: pino.Logger,
		private readonly domainCrawlEnabled: boolean,
		private readonly crawlJobPriority: number,
		private readonly jobSettings: JobSettings,
	) {
		this.baseJobOpts = buildBaseJobOpts(jobSettings);
	}

	private readonly baseJobOpts: ReturnType<typeof buildBaseJobOpts>;

	async enqueueExactAndWait(
		url: string,
		time: string,
		onProgress?: JobProgressListener,
	): Promise<void> {
		const jobId = exactJobId(url, time);
		const job = await this.exactQueue.add(
			"exact",
			{ url, time },
			{ ...this.baseJobOpts, jobId, priority: FOREGROUND_PRIORITY },
		);

		this.logger.debug(
			{ jobId: job.id, url, time },
			"[archive-job-client] enqueued exact, awaiting",
		);

		// Subscribe to QueueEvents 'progress' filtered by our jobId. BullMQ emits
		// `{ jobId, data }` where data is the JobProgress we passed to
		// updateProgress in the worker. Unsubscribe in finally so a hung
		// callback can't leak listeners across calls.
		const progressHandler = ({ jobId: evJobId, data }: { jobId: string; data: unknown }): void => {
			if (evJobId !== job.id) return;
			if (!onProgress) return;
			if (!isJobProgress(data)) return;
			try {
				onProgress(data);
			} catch (e) {
				this.logger.warn(
					{ jobId: evJobId, err: e instanceof Error ? e.message : String(e) },
					"[archive-job-client] onProgress callback threw",
				);
			}
		};
		// Subscribe BEFORE the promotion below so an early progress event from a
		// crawl job already in-flight (the dedup case) isn't missed.
		if (onProgress) this.exactEvents.on("progress", progressHandler);

		// Promote to the foreground priority. The deterministic jobId means this
		// add may have deduped onto a job already queued by a domain crawl at a
		// lower (numerically higher) priority; `add` returns that existing job
		// WITHOUT overwriting its priority, so re-assert it explicitly. Issued
		// fire-and-forget: blocking the foreground wait on the reorder buys
		// nothing, and changePriority rejects harmlessly if the job has already
		// moved to active/completed (nothing left to reorder).
		job.changePriority({ priority: FOREGROUND_PRIORITY }).catch((e) => {
			this.logger.debug(
				{ jobId: job.id, err: e instanceof Error ? e.message : String(e) },
				"[archive-job-client] changePriority skipped (job not in a reprioritizable state)",
			);
		});

		try {
			await job.waitUntilFinished(this.exactEvents, this.jobSettings.waitTimeoutMs);
		} finally {
			if (onProgress) this.exactEvents.off("progress", progressHandler);
		}
	}

	async enqueueExact(url: string, time: string, crawl?: CrawlMeta): Promise<void> {
		const jobId = exactJobId(url, time);
		const data: ExactUrlJob = crawl ? { url, time, crawl } : { url, time };
		// Crawl-derived exact jobs run at a lower priority so a large crawl
		// backlog cannot starve real-time (foreground) requests. A plain
		// fire-and-forget exact (no crawl provenance) stays unprioritized.
		const opts = crawl
			? { ...this.baseJobOpts, jobId, priority: this.crawlJobPriority }
			: { ...this.baseJobOpts, jobId };
		await this.exactQueue.add("exact", data, opts);
		this.logger.debug(
			{ jobId, url, time, crawlDepth: crawl?.depth, priority: crawl ? this.crawlJobPriority : undefined },
			"[archive-job-client] enqueued exact",
		);
	}

	async enqueueDomainCrawl(host: string, time: string): Promise<void> {
		if (!this.domainCrawlEnabled) return;
		const jobId = crawlJobId(host, time);
		await this.crawlQueue.add("crawl", { host, time }, { ...this.baseJobOpts, jobId });
		this.logger.debug({ jobId, host, time }, "[archive-job-client] enqueued crawl");
	}
}
