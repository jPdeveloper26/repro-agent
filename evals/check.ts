// Verifies the dataset: each reference repro must show the bug on the affected version
// and come back clean on the fixed version. Run with: npm run check [-- case-id ...]
import { writeFileSync, mkdirSync } from "node:fs";
import { CASES } from "./cases.ts";
import { runAttempt, type RunResult } from "../src/harness.ts";

const only = process.argv.slice(2);
const cases = only.length ? CASES.filter((c) => only.includes(c.id)) : CASES;
const lines: string[] = [];
let passed = 0;

for (const c of cases) {
    const attempt = { php: c.php, ...c.reference };
    const affected = await runAttempt({ ...attempt, wp: c.affected }, { log: (m) => console.error(`  ${m}`) });
    const fixed = await runAttempt({ ...attempt, wp: c.fixed });
    const ok = affected.verdict === "reproduced" && fixed.verdict === "not_reproduced";
    if (ok) passed++;
    const line = `${ok ? "PASS" : "FAIL"}  ${c.id} (#${c.ticket})\n      ${c.affected}: ${describe(affected)}\n      ${c.fixed}: ${describe(fixed)}`;
    console.log(line);
    lines.push(line);
}

const summary = `${passed}/${cases.length} reference repros reproduce on the affected version and not on the fixed one`;
console.log(`\n${summary}`);
if (!only.length) {
    mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
    writeFileSync(new URL("./results/check.txt", import.meta.url), `${lines.join("\n")}\n\n${summary}\n`);
}
process.exitCode = passed === cases.length ? 0 : 1;

function describe(result: RunResult): string {
    const detail = result.evidence ?? result.error ?? "";
    return `${result.verdict}${detail ? ` - ${detail.slice(0, 200)}` : ""}`;
}
