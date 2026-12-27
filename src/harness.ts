import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Attempt, setupBlueprint, validateAttempt } from "./blueprint.ts";
import { probeLocation } from "./probe.ts";
import { ensureWordPress, normalizeVersion } from "./wordpress.ts";

export type Verdict = "reproduced" | "not_reproduced" | "probe_crashed" | "no_verdict" | "setup_failed" | "invalid";

export interface RunResult {
    verdict: Verdict;
    evidence?: string;
    error?: string;
    warnings: Array<{ level: string; message: string; file?: string; line?: number }>;
    output?: string;
    wp?: string;
    php?: string;
    log?: string;
    durationMs: number;
}

export interface RunOptions {
    // "cache": WordPress from the local cache (works offline). "download": Playground fetches it from wordpress.org.
    source?: "cache" | "download";
    timeoutMs?: number;
    log?: (message: string) => void;
}

const require = createRequire(import.meta.url);
const CLI = join(dirname(require.resolve("@wp-playground/cli/package.json")), "wp-playground.js");

export async function runAttempt(attempt: Attempt, options: RunOptions = {}): Promise<RunResult> {
    const started = Date.now();
    attempt = { ...attempt, wp: normalizeVersion(String(attempt.wp ?? "")) };
    const problems = validateAttempt(attempt);
    if (problems.length) {
        return { verdict: "invalid", error: problems.join("\n"), warnings: [], durationMs: 0 };
    }

    const source = options.source ?? "cache";
    sweepLeftovers();
    const work = mkdtempSync(join(tmpdir(), "repro-"));
    try {
        const outDir = join(work, "out");
        const blueprintFile = join(work, "blueprint.json");
        mkdirSync(outDir);
        writeFileSync(blueprintFile, JSON.stringify(setupBlueprint(attempt), null, 2));

        const args = [CLI, "run-blueprint", `--blueprint=${blueprintFile}`, `--php=${attempt.php}`, "--verbosity=normal", "--mount-dir", outDir, "/out"];
        if (source === "cache") {
            const pristine = await ensureWordPress(attempt.wp, options.log);
            const site = join(work, "wordpress");
            cpSync(pristine, site, { recursive: true });
            args.push("--mount-dir-before-install", site, "/wordpress", "--wordpress-install-mode=install-from-existing-files");
        } else {
            args.push(`--wp=${attempt.wp}`);
        }

        const { code, log, timedOut } = await runCli(args, work, options.timeoutMs ?? 180_000);
        const resultFile = join(outDir, "result.json");
        if (existsSync(resultFile)) {
            const data = JSON.parse(readFileSync(resultFile, "utf8")) as Partial<RunResult> & { file?: string; line?: number };
            const where = probeLocation(data.file, data.line);
            return {
                verdict: (data.verdict as Verdict) ?? "no_verdict",
                evidence: data.evidence,
                error: data.error ? `${data.error}${where ? ` (${where})` : ""}` : undefined,
                warnings: (data.warnings ?? []).map((w) => (/eval\.php$/.test(w.file ?? "") ? { ...w, file: probeLocation(w.file, w.line), line: undefined } : w)),
                output: data.output || undefined,
                wp: data.wp,
                php: data.php,
                durationMs: Date.now() - started,
            };
        }
        return {
            verdict: "setup_failed",
            error: timedOut
                ? `Playground did not finish within ${Math.round((options.timeoutMs ?? 180_000) / 1000)} seconds.`
                : `Playground exited with code ${code} before the probe wrote a result. A setup step probably failed.`,
            warnings: [],
            log: tail(log, 40),
            durationMs: Date.now() - started,
        };
    } finally {
        cleanUp(work);
    }
}

// Windows can hold files for a moment after Playground exits (often antivirus scanning the
// fresh WordPress copy); retry, and never let cleanup fail a run.
function cleanUp(dir: string): boolean {
    try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
        return true;
    } catch {
        return false;
    }
}

// Folders that couldn't be removed right after a run are usually free a minute later,
// so each run first removes leftovers older than five minutes.
let warned = false;
function sweepLeftovers(): void {
    const cutoff = Date.now() - 5 * 60_000;
    let stuck = 0;
    for (const name of readdirSync(tmpdir())) {
        if (!name.startsWith("repro-")) continue;
        const dir = join(tmpdir(), name);
        try {
            if (statSync(dir).mtimeMs > cutoff) continue;
        } catch {
            continue;
        }
        if (!cleanUp(dir)) stuck++;
    }
    if (stuck && !warned) {
        warned = true;
        console.error(`Note: ${stuck} old repro- folder(s) in ${tmpdir()} could not be removed yet. Something is keeping them open.`);
    }
}

function runCli(args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; log: string; timedOut: boolean }> {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
        let log = "";
        let timedOut = false;
        const collect = (chunk: Buffer) => {
            log += chunk.toString();
            if (log.length > 200_000) log = log.slice(-100_000);
        };
        child.stdout.on("data", collect);
        child.stderr.on("data", collect);
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
        }, timeoutMs);
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({ code, log, timedOut });
        });
    });
}

function tail(text: string, lines: number): string {
    return text
        .split("\n")
        .filter((line) => line.trim() && !line.includes("default worker count"))
        .slice(-lines)
        .join("\n");
}

export function formatResult(result: RunResult): string {
    const lines = [`verdict: ${result.verdict}`];
    if (result.wp || result.php) lines.push(`ran on: WordPress ${result.wp ?? "?"}, PHP ${result.php ?? "?"}`);
    if (result.evidence) lines.push(`evidence: ${result.evidence}`);
    if (result.error) lines.push(`error: ${result.error}`);
    if (result.warnings.length) {
        lines.push("PHP warnings/notices during the probe:");
        for (const w of result.warnings) lines.push(`  ${w.level}: ${w.message}${w.file ? ` (${w.file}${w.line != null ? `:${w.line}` : ""})` : ""}`);
    }
    if (result.output) lines.push(`output:\n${result.output}`);
    if (result.log) lines.push(`Playground log (last lines):\n${result.log}`);
    lines.push(`took ${(result.durationMs / 1000).toFixed(1)}s`);
    return lines.join("\n");
}
