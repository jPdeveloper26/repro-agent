import { type Attempt, type BlueprintStep, PHP_VERSIONS } from "./blueprint.ts";
import { readCoreFile, searchCore } from "./core-source.ts";
import { formatResult, runAttempt, type RunOptions, type RunResult } from "./harness.ts";
import type { ToolSpec } from "./providers.ts";

const attemptProperties = {
    wp: { type: "string", description: 'WordPress version, e.g. "6.6" or "6.6.1".' },
    php: { type: "string", enum: PHP_VERSIONS, description: "PHP version." },
    steps: {
        type: "array",
        items: { type: "object" },
        description: "Blueprint steps to run before the probe, e.g. writeFile for an mu-plugin, setSiteOptions, installPlugin. Use [] if none.",
    },
    probe: {
        type: "string",
        description: "PHP code (no <?php tag) that runs after WordPress loads and calls repro_result(true|false, 'evidence').",
    },
};

export const TOOLS: ToolSpec[] = [
    {
        name: "try_repro",
        description: "Run a reproduction attempt in WordPress Playground and return the verdict, evidence, PHP warnings and errors.",
        inputSchema: { type: "object", properties: attemptProperties, required: ["wp", "php", "steps", "probe"] },
    },
    {
        name: "read_core_file",
        description: "Read lines from a WordPress core file of a given version, e.g. wp-includes/comment-template.php.",
        inputSchema: {
            type: "object",
            properties: {
                wp: attemptProperties.wp,
                path: { type: "string", description: "Path relative to the WordPress root." },
                start_line: { type: "integer", description: "First line, default 1." },
                end_line: { type: "integer", description: "Last line, at most 250 lines after start_line." },
            },
            required: ["wp", "path"],
        },
    },
    {
        name: "search_core",
        description: "Search WordPress core PHP files of a given version for a literal string (case-insensitive). Returns up to 40 matching lines.",
        inputSchema: {
            type: "object",
            properties: {
                wp: attemptProperties.wp,
                pattern: { type: "string", description: "Text to find, e.g. a function name." },
                path: { type: "string", description: "Optional folder or file to limit the search, e.g. wp-includes/rest-api." },
            },
            required: ["wp", "pattern"],
        },
    },
    {
        name: "submit",
        description: "Submit the final reproduction. It is run once more and accepted only if the verdict is reproduced.",
        inputSchema: {
            type: "object",
            properties: {
                ...attemptProperties,
                summary: { type: "string", description: "Two or three sentences: what the bug is and how the probe shows it." },
            },
            required: ["wp", "php", "steps", "probe", "summary"],
        },
    },
];

export interface Submission extends Attempt {
    summary: string;
}

export interface ToolState {
    runs: number;
    repeatsRefused: number;
    // Refused repeats in a row; reset by any attempt that actually runs.
    consecutiveRefusals: number;
    accepted?: { submission: Submission; result: RunResult };
}

export type Runner = (attempt: Attempt, options: RunOptions) => Promise<RunResult>;

export function toAttempt(input: Record<string, unknown>): Attempt {
    let steps = input.steps;
    if (typeof steps === "string") {
        try {
            steps = JSON.parse(steps);
        } catch {
            steps = null;
        }
    }
    return {
        wp: String(input.wp ?? ""),
        php: String(input.php ?? "8.2"),
        steps: (Array.isArray(steps) ? steps : steps == null ? [] : steps) as BlueprintStep[],
        probe: String(input.probe ?? ""),
    };
}

// Two attempts are the same if they would run the same thing; whitespace in the probe doesn't count.
export function attemptKey(attempt: Attempt): string {
    return JSON.stringify([attempt.wp.trim().replace(/^(\d+\.\d+)\.0$/, "$1"), attempt.php, attempt.steps, attempt.probe.replace(/\s+/g, " ").trim()]);
}

export function createToolHandler(options: { run?: Runner; runOptions?: RunOptions; maxRuns?: number; allowRepeats?: boolean } = {}) {
    const run = options.run ?? runAttempt;
    const maxRuns = options.maxRuns ?? 15;
    const state: ToolState = { runs: 0, repeatsRefused: 0, consecutiveRefusals: 0 };
    const history = new Map<string, { run: number; verdict: string }>();

    async function handle(name: string, input: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
        try {
            if (name === "read_core_file") {
                return { text: await readCoreFile(String(input.wp), String(input.path ?? ""), Number(input.start_line ?? 1), input.end_line == null ? undefined : Number(input.end_line)), isError: false };
            }
            if (name === "search_core") {
                return { text: await searchCore(String(input.wp), String(input.pattern ?? ""), String(input.path ?? "")), isError: false };
            }
            if (name === "try_repro" || name === "submit") {
                const attempt = toAttempt(input);
                const key = attemptKey(attempt);
                const previous = history.get(key);
                // Rerunning an attempt that didn't reproduce gives the same result, so it is refused
                // without using a run. Submitting one that did reproduce is fine.
                if (previous && previous.verdict !== "reproduced" && !options.allowRepeats) {
                    state.repeatsRefused++;
                    state.consecutiveRefusals++;
                    return {
                        text: `Not run: this is the same attempt as run ${previous.run}, which gave "${previous.verdict}". Running it again gives the same result. Read that run's output, then change the probe, the setup steps or the version.`,
                        isError: true,
                    };
                }
                if (state.runs >= maxRuns) return { text: `The budget of ${maxRuns} runs is used up. Stop and explain what you found.`, isError: true };
                state.runs++;
                state.consecutiveRefusals = 0;
                const result = await run(attempt, options.runOptions ?? {});
                if (result.verdict !== "invalid") history.set(key, { run: state.runs, verdict: result.verdict });
                const text = formatResult(result);
                if (name === "try_repro") return { text, isError: result.verdict === "invalid" || result.verdict === "setup_failed" };
                if (result.verdict === "reproduced") {
                    state.accepted = { submission: { ...attempt, summary: String(input.summary ?? "") }, result };
                    return { text: `Accepted.\n${text}`, isError: false };
                }
                return { text: `Not accepted: the verdict must be "reproduced".\n${text}`, isError: true };
            }
            return { text: `Unknown tool ${name}.`, isError: true };
        } catch (error) {
            return { text: `Tool error: ${error instanceof Error ? error.message : String(error)}`, isError: true };
        }
    }

    return { handle, state };
}
