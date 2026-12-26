import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { reproduce } from "./agent.ts";
import { playgroundUrl, shareableBlueprint } from "./blueprint.ts";
import { claudeProvider, ollamaProvider, type Provider } from "./providers.ts";

const USAGE = `Usage: npm run repro -- <report.md> [options]

Options:
  --ollama <model>      Use a local model through Ollama, e.g. qwen3:8b
  --model <model>       Claude model (default: claude-sonnet-5-6, needs ANTHROPIC_API_KEY)
  --download            Let Playground download WordPress from wordpress.org instead of the local cache
  --max-runs <n>        Playground runs allowed (default 15)
  --out <dir>           Where to write blueprint.json and the transcript (default: ./out)`;

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        ollama: { type: "string" },
        model: { type: "string", default: process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5-6" },
        download: { type: "boolean", default: false },
        "max-runs": { type: "string", default: "15" },
        out: { type: "string", default: "out" },
        help: { type: "boolean", default: false },
    },
});

if (values.help || !positionals[0]) {
    console.error(USAGE);
    process.exit(values.help ? 0 : 1);
}
if (!existsSync(positionals[0])) {
    console.error(`No such file: ${positionals[0]}`);
    process.exit(1);
}
const report = readFileSync(positionals[0], "utf8");

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

let provider: Provider;
if (values.ollama) {
    provider = ollamaProvider(values.ollama);
} else {
    if (!process.env.ANTHROPIC_API_KEY) {
        console.error("ANTHROPIC_API_KEY is not set. Add it to .env, or use --ollama <model> for a local model.");
        process.exit(1);
    }
    provider = claudeProvider(values.model);
}

console.error(`Reproducing with ${provider.label}...\n`);
const result = await reproduce(report, {
    provider,
    maxRuns: Number(values["max-runs"]),
    runOptions: { source: values.download ? "download" : "cache", log: (m) => console.error(`  ${m}`) },
    onEvent: (event) => {
        if (event.type === "text") console.error(`\n${event.text}\n`);
        else {
            const target = event.name === "read_core_file" || event.name === "search_core" ? ` ${event.input.path ?? ""} ${event.input.pattern ?? ""}`.trimEnd() : ` WordPress ${event.input.wp}, PHP ${event.input.php}`;
            const verdict = /verdict: (\w+)/.exec(event.result)?.[1];
            console.error(`  > ${event.name}${target}${verdict ? ` -> ${verdict}` : event.isError ? " -> error" : ""}`);
        }
    },
});

const outDir = values.out;
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "transcript.json"), JSON.stringify(result.transcript, null, 2));

if (result.accepted) {
    const { submission, result: run } = result.accepted;
    const blueprint = shareableBlueprint(submission, "Bug reproduction");
    writeFileSync(join(outDir, "blueprint.json"), JSON.stringify(blueprint, null, 2));
    console.log(`Reproduced on WordPress ${submission.wp}, PHP ${submission.php}.`);
    console.log(`Evidence: ${run.evidence ?? ""}`);
    if (submission.summary) console.log(`\n${submission.summary}`);
    console.log(`\nBlueprint: ${join(outDir, "blueprint.json")}`);
    console.log(`Open in Playground: ${playgroundUrl(blueprint)}`);
} else {
    console.log(`Not reproduced (${result.stoppedBy}) after ${result.runs} Playground runs.`);
    if (result.finalText) console.log(`\n${result.finalText}`);
    process.exitCode = 2;
}
console.error(`\n${result.steps} model turns, ${result.usage.input} input / ${result.usage.output} output tokens.`);
