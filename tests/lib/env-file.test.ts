import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnvFileIfRequested, resolveEnvFilePath } from "../../src/lib/env-file";

describe("resolveEnvFilePath", () => {
	it("returns undefined when neither the flag nor ENV_FILE is given", () => {
		expect(resolveEnvFilePath([], {})).toBeUndefined();
		expect(resolveEnvFilePath([], { ENV_FILE: "" })).toBeUndefined();
	});

	it("reads ENV_FILE", () => {
		expect(resolveEnvFilePath([], { ENV_FILE: "/etc/tm.env" })).toBe("/etc/tm.env");
	});

	it("reads --dotenv=<path> and --dotenv <path>", () => {
		expect(resolveEnvFilePath(["--dotenv=/a.env"], {})).toBe("/a.env");
		expect(resolveEnvFilePath(["--verbose", "--dotenv", "/b.env"], {})).toBe("/b.env");
	});

	it("lets the command-line flag win over ENV_FILE", () => {
		expect(resolveEnvFilePath(["--dotenv=/flag.env"], { ENV_FILE: "/var.env" })).toBe(
			"/flag.env",
		);
	});

	it("rejects the flag without a path", () => {
		expect(() => resolveEnvFilePath(["--dotenv="], {})).toThrow(/needs a file path/);
		expect(() => resolveEnvFilePath(["--dotenv"], {})).toThrow(/needs a file path/);
	});
});

describe("loadEnvFileIfRequested", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "tm-envfile-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("does nothing (and does not throw) when no file is passed", () => {
		const readFile = jest.fn();
		expect(loadEnvFileIfRequested([], {}, readFile)).toEqual({ status: "none" });
		expect(readFile).not.toHaveBeenCalled();
	});

	it("merges the file into env without overriding variables already set", () => {
		const file = join(dir, "test.env");
		writeFileSync(file, '# comment\nA=from_file\nexport B="quoted"\nC=from_file\n');
		const env: NodeJS.ProcessEnv = { C: "from_env" };

		expect(loadEnvFileIfRequested([`--dotenv=${file}`], env)).toEqual({
			status: "loaded",
			path: file,
			keys: 2,
		});
		expect(env).toEqual({ A: "from_file", B: "quoted", C: "from_env" });
	});

	it("throws when a file is passed but does not exist", () => {
		const missing = join(dir, "missing.env");
		expect(() => loadEnvFileIfRequested([], { ENV_FILE: missing })).toThrow(
			`Env file "${missing}" does not exist`,
		);
	});

	it("does not throw when the file exists but cannot be read; reports it instead", () => {
		// A directory exists but can't be read as a file (EISDIR).
		const result = loadEnvFileIfRequested([`--dotenv=${dir}`], {});
		expect(result).toMatchObject({ status: "unreadable", path: dir });
	});
});
