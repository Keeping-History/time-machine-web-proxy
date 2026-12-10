import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/** Environment variable that names an env file to load at startup. */
export const ENV_FILE_VAR = "ENV_FILE";
/**
 * Command-line flag that names an env file: `--dotenv=<path>` or `--dotenv <path>`.
 * Deliberately not `--env-file`: Node 22 claims that flag from anywhere on the
 * command line (even after the script name) and handles it itself.
 */
export const ENV_FILE_FLAG = "--dotenv";

/**
 * Which env file to load, if any. The command-line flag wins over ENV_FILE, so
 * a one-off `node timemachine.js --dotenv=other.env` can override a file set
 * in the container's environment. Returns undefined when neither is given.
 */
export function resolveEnvFilePath(
	argv: readonly string[],
	env: NodeJS.ProcessEnv,
): string | undefined {
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg.startsWith(`${ENV_FILE_FLAG}=`)) {
			return nonEmpty(arg.slice(ENV_FILE_FLAG.length + 1), ENV_FILE_FLAG);
		}
		if (arg === ENV_FILE_FLAG) {
			return nonEmpty(argv[i + 1] ?? "", ENV_FILE_FLAG);
		}
	}
	const fromEnv = env[ENV_FILE_VAR];
	return fromEnv ? fromEnv : undefined;
}

function nonEmpty(path: string, source: string): string {
	if (!path) throw new Error(`${source} needs a file path`);
	return path;
}

export type EnvFileResult =
	| { status: "none" }
	| { status: "loaded"; path: string; keys: number }
	| { status: "unreadable"; path: string; reason: string };

/**
 * Merges `KEY=value` lines from the requested env file into `env`, parsed by
 * Node's built-in .env parser (comments, quotes, `export`, multi-line values).
 *
 * - No file requested → nothing happens.
 * - File requested but it does not exist → throws, so a typo in the path
 *   fails startup instead of silently running on defaults.
 * - File exists but can't be read (permissions, a directory, …) → does not
 *   throw; returns `unreadable` so the caller can log a warning.
 *
 * Variables already set in `env` are never overwritten: the container /
 * Kubernetes environment always wins over the file. Must run before
 * loadConfig().
 */
export function loadEnvFileIfRequested(
	argv: readonly string[] = process.argv.slice(2),
	env: NodeJS.ProcessEnv = process.env,
	readFile: (path: string) => string = (p) => readFileSync(p, "utf8"),
): EnvFileResult {
	const path = resolveEnvFilePath(argv, env);
	if (!path) return { status: "none" };

	let content: string;
	try {
		content = readFile(path);
	} catch (e) {
		if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
			throw new Error(`Env file "${path}" does not exist`);
		}
		return { status: "unreadable", path, reason: e instanceof Error ? e.message : String(e) };
	}

	const parsed = parseEnv(content);
	let keys = 0;
	for (const [key, value] of Object.entries(parsed)) {
		if (env[key] !== undefined) continue;
		env[key] = value;
		keys++;
	}
	return { status: "loaded", path, keys };
}
