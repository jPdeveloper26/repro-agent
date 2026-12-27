// Runs the agent on every case and scores it. Results are saved per case, so an interrupted
// run picks up where it stopped. Usage:
//   npm run eval -- --ollama qwen3:8b
//   npm run eval -- --model claude-sonnet-5-6 [--cases id1,id2] [--rerun]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { reproduce } from "../src/agent.ts";
import { runAttempt } from "../src/harness.ts";
import { claudeProvider, ollamaProvider, type Provider } from "../src/providers.ts";
import { CASES } from "./cases.ts";
import { type CaseScore, score, summarize } from "./grade.ts";

const { values } = parseArgs({
    options: {
        ollama: { type: "string" },
        model: { type: "string", default: "claude-sonnet-5-6" },
        cases: { type: "string" },
        "max-runs": { type: "string", default: "15" },
        rerun: { type: "boolean", default: false },
        "allow-repeats": { type: "boolean", default: false },
    },
});

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

let provider: Provider;
if (values.ollama) provider = ollamaProvider(values.ollama);
else {
    if (!process.env.ANTHROPIC_API_KEY) {
        console.error("ANTHROPIC_API_KEY is not set. Add it to .env, or use --ollama <model>.");
        process.exit(1);
    }
    provider = claudeProvider(values.model);
}

const selected = values.cases ? CASES.filter((c) => values.cases!.split(",").includes(c.id)) : CASES;
// Results are kept per agent version, so a new version never skips cases saved by an old one.
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const runName = `${provider.label.replace(/[^a-z0-9.-]+/gi, "_")}_v${version}${values["allow-repeats"] ? "_allow-repeats" : ""}`;
const dir = new URL(`./results/${runName}/`, import.meta.url);
mkdirSync(dir, { recursive: true });

const scores: Array<{ id: string } & CaseScore> = [];
for (const c of selected) {
    const file = new URL(`${c.id}.json`, dir);
    if (existsSync(file) && !values.rerun) {
        const saved = JSON.parse(readFileSync(file, "utf8"));
        scores.push({ id: c.id, ...saved.score });
        console.log(`skip  ${c.id} (saved: ${saved.score.resolved ? "resolved" : "not resolved"})`);
        continue;
    }

    const started = Date.now();
    const agent = await reproduce(c.report, { provider, maxRuns: Number(values["max-runs"]), allowRepeats: values["allow-repeats"] });
    const fixedRun = agent.accepted
        ? await runAttempt({ ...agent.accepted.submission, wp: c.fixed })
        : undefined;
    const result = score(agent, fixedRun);
    scores.push({ id: c.id, ...result });

    writeFileSync(
        file,
        JSON.stringify(
            {
                case: c.id,
                ticket: `https://core.trac.wordpress.org/ticket/${c.ticket}`,
                model: provider.label,
                score: result,
                stoppedBy: agent.stoppedBy,
                runs: agent.runs,
                repeatsRefused: agent.repeatsRefused,
                steps: agent.steps,
                usage: agent.usage,
                seconds: Math.round((Date.now() - started) / 1000),
                submission: agent.accepted?.submission,
                evidence: agent.accepted?.result.evidence,
                fixedRun,
                finalText: agent.finalText,
                transcript: agent.transcript,
            },
            null,
            2,
        ),
    );
    const status = result.resolved ? "resolved" : result.accepted ? `accepted, but ${result.fixedVerdict} on ${c.fixed}` : `not reproduced (${agent.stoppedBy})`;
    console.log(`${result.resolved ? "PASS" : "FAIL"}  ${c.id}: ${status}, ${agent.runs} runs, ${Math.round((Date.now() - started) / 1000)}s`);
}

const summary = summarize(scores);
console.log(`\n${provider.label}: ${summary}`);
writeFileSync(new URL("summary.json", dir), JSON.stringify({ model: provider.label, summary, scores }, null, 2));
