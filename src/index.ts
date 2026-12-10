// ACKNOWLEGEMENT:
// This project is slightly adapted from the work of Rémi, an amazing
// developer who also loves retro computing.
// The inspiration source: https://github.com/remino/timeprox
// Rémi's website: https://remino.net

import { ensureCacheDir, loadConfig, validateConfig } from "./lib/config";
import { Dependencies } from "./lib/dependencies";
import { loadEnvFileIfRequested } from "./lib/env-file";
import { createLogger, logger as bootErrorLogger } from "./lib/logger";
import { installOutboundProxy } from "./lib/outbound-proxy";
import { installProcessErrorHandlers } from "./lib/process-error-handlers";
import { TimeMachineService } from "./services/time-machine";

// Install before main() so escaped rejections during async startup (prewarm,
// ws events, timer callbacks) produce a fatal log line and exit 1 instead of
// crashing Node silently on Cloud Run.
installProcessErrorHandlers(bootErrorLogger);

async function main(): Promise<void> {
	// Optional `.env`-style file (ENV_FILE=<path> or --dotenv=<path>), merged
	// into process.env before anything reads it. Real env vars win over the file.
	const envFile = loadEnvFileIfRequested();
	const config = loadConfig();
	ensureCacheDir(config.cacheDir);

	// Install the outbound HTTP proxy dispatcher BEFORE constructing Dependencies
	// so BullMQ's Lua-loader probes (at Queue construction) and every downstream
	// fetch() — including the wayback-machine-downloader's internal CDX queries —
	// route through the configured proxy. setGlobalDispatcher is a process-wide
	// mutation; this is the single call site. The await ensures startup probes
	// complete (and throw if all proxies are unreachable) before we go further.
	const bootLogger = createLogger();
	validateConfig(config, bootLogger);
	if (envFile.status === "loaded") {
		bootLogger.info({ envFile: envFile.path, keys: envFile.keys }, "[config] loaded env file");
	} else if (envFile.status === "unreadable") {
		bootLogger.warn(
			{ envFile: envFile.path, reason: envFile.reason },
			"[config] env file exists but could not be read — continuing without it",
		);
	}
	const outboundProxy = await installOutboundProxy(config, bootLogger);

	const dependencies = new Dependencies(config, outboundProxy);
	const { logger, shutdown, proxy, cache, validator } = dependencies.get();
	const service = new TimeMachineService(
		config,
		proxy,
		cache,
		validator,
		shutdown,
		logger,
		() => dependencies.close(),
		() => dependencies.getStatus(),
	);

	service.start();
}

main().catch((err) => {
	// bootLogger may not be available if loadConfig itself failed; fall back to
	// stderr so the failure is at least visible in container logs.
	console.error("[boot] startup failed:", err instanceof Error ? (err.stack ?? err.message) : err);
	process.exit(1);
});
