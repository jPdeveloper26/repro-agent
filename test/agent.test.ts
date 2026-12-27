import { test } from "node:test";
import assert from "node:assert/strict";
import { reproduce } from "../src/agent.ts";
import type { Attempt } from "../src/blueprint.ts";
import type { RunResult } from "../src/harness.ts";
import type { ChatMessage, ChatReply, Provider } from "../src/providers.ts";
import { score, summarize } from "../evals/grade.ts";

// A provider that plays back a fixed list of replies, so the loop can be tested without a model.
function scripted(replies: ChatReply[]): Provider & { seen: ChatMessage[][] } {
    const seen: ChatMessage[][] = [];
    let index = 0;
    return {
        label: "scripted",
        seen,
        async chat(_system, messages) {
            seen.push(structuredClone(messages));
            const reply = replies[index++];
            if (!reply) throw new Error("no more scripted replies");
            return reply;
        },
    };
}

const call = (name: string, input: Record<string, unknown>, id = name): ChatReply => ({
    text: "",
    toolCalls: [{ id, name, input }],
    usage: { input: 10, output: 5 },
});

const attempt = { wp: "6.6", php: "8.2", steps: [], probe: "repro_result( true, 'boom' );" };
const fakeRun = (verdict: RunResult["verdict"]) => async (_a: Attempt): Promise<RunResult> => ({
    verdict,
    evidence: verdict === "reproduced" ? "boom" : "fine",
    warnings: [],
    durationMs: 1,
});

test("a reproduced submit ends the run", async () => {
    const provider = scripted([call("try_repro", attempt), call("submit", { ...attempt, summary: "It breaks." })]);
    const result = await reproduce("report", { provider, run: fakeRun("reproduced") });
    assert.equal(result.stoppedBy, "accepted");
    assert.equal(result.runs, 2);
    assert.equal(result.accepted?.submission.summary, "It breaks.");
    assert.deepEqual(result.usage, { input: 20, output: 10 });
});

test("a submit that doesn't reproduce is refused and the agent can continue", async () => {
    const verdicts: RunResult["verdict"][] = ["not_reproduced", "reproduced"];
    const provider = scripted([call("submit", { ...attempt, summary: "a" }, "s1"), call("submit", { ...attempt, probe: "repro_result( true, 'second try' );", summary: "b" }, "s2")]);
    const result = await reproduce("report", { provider, run: async (a) => fakeRun(verdicts.shift()!)(a) });
    assert.equal(result.stoppedBy, "accepted");
    assert.equal(result.accepted?.submission.summary, "b");
    const toolTurn = provider.seen[1]!.at(-1) as Extract<ChatMessage, { role: "tool" }>;
    assert.equal(toolTurn.results[0]!.isError, true);
    assert.match(toolTurn.results[0]!.text, /Not accepted/);
});

test("the run budget is enforced", async () => {
    const provider = scripted([call("try_repro", attempt, "a"), call("try_repro", { ...attempt, wp: "6.6.1" }, "b"), { text: "I could not reproduce it.", toolCalls: [], usage: { input: 1, output: 1 } }]);
    const result = await reproduce("report", { provider, run: fakeRun("not_reproduced"), maxRuns: 1 });
    assert.equal(result.stoppedBy, "gave_up");
    assert.equal(result.runs, 1);
    const toolTurn = provider.seen[2]!.at(-1) as Extract<ChatMessage, { role: "tool" }>;
    assert.match(toolTurn.results[0]!.text, /budget of 1 runs/);
    assert.equal(result.finalText, "I could not reproduce it.");
});

test("a provider error stops the run cleanly", async () => {
    const result = await reproduce("report", { provider: scripted([]), run: fakeRun("reproduced") });
    assert.equal(result.stoppedBy, "provider_error");
    assert.match(result.finalText, /no more scripted replies/);
});

test("scoring requires the blueprint to be clean on the fixed version", () => {
    const accepted = { accepted: { submission: { ...attempt, summary: "" }, result: { verdict: "reproduced" as const, warnings: [], durationMs: 1 } } };
    assert.deepEqual(score(accepted, { verdict: "not_reproduced", warnings: [], durationMs: 1 }), { accepted: true, cleanOnFixed: true, resolved: true, fixedVerdict: "not_reproduced" });
    // A probe that always says "reproduced" is caught by the fixed version.
    assert.equal(score(accepted, { verdict: "reproduced", warnings: [], durationMs: 1 }).resolved, false);
    // So is one that crashes there.
    assert.equal(score(accepted, { verdict: "probe_crashed", warnings: [], durationMs: 1 }).resolved, false);
    assert.equal(score({ accepted: undefined }).resolved, false);
    assert.equal(summarize([{ id: "a", ...score(accepted, { verdict: "not_reproduced", warnings: [], durationMs: 1 }) }, { id: "b", ...score({}) }]), "resolved 1/2, accepted 1, clean on fixed version 1");
});

test("an attempt that already failed is refused without using a run", async () => {
    const provider = scripted([
        call("try_repro", attempt, "a"),
        call("try_repro", { ...attempt, probe: "repro_result(  true,\n 'boom' );" }, "b"), // same probe, different whitespace
        call("try_repro", { ...attempt, wp: "6.6.1" }, "c"), // a real change
        { text: "Done.", toolCalls: [], usage: { input: 1, output: 1 } },
    ]);
    let calls = 0;
    const result = await reproduce("report", { provider, run: async (a) => (calls++, fakeRun("not_reproduced")(a)) });
    assert.equal(calls, 2);
    assert.equal(result.runs, 2);
    assert.equal(result.repeatsRefused, 1);
    const refused = provider.seen[2]!.at(-1) as Extract<ChatMessage, { role: "tool" }>;
    assert.match(refused.results[0]!.text, /same attempt as run 1, which gave "not_reproduced"/);
});

test("submitting an attempt that already reproduced is allowed", async () => {
    const provider = scripted([call("try_repro", attempt, "a"), call("submit", { ...attempt, summary: "ok" }, "b")]);
    const result = await reproduce("report", { provider, run: fakeRun("reproduced") });
    assert.equal(result.stoppedBy, "accepted");
    assert.equal(result.repeatsRefused, 0);
});

test("repeats can be allowed, as in version 0.1.0", async () => {
    const provider = scripted([call("try_repro", attempt, "a"), call("try_repro", attempt, "b"), { text: "x", toolCalls: [], usage: { input: 1, output: 1 } }]);
    const result = await reproduce("report", { provider, run: fakeRun("not_reproduced"), allowRepeats: true });
    assert.equal(result.runs, 2);
    assert.equal(result.repeatsRefused, 0);
});

test("an agent that keeps resending a refused attempt is stopped as stuck", async () => {
    const replies = [call("try_repro", attempt, "a")];
    for (let i = 0; i < 10; i++) replies.push(call("try_repro", attempt, `r${i}`));
    const provider = scripted(replies);
    const result = await reproduce("report", { provider, run: fakeRun("probe_crashed") });
    assert.equal(result.stoppedBy, "stuck");
    assert.equal(result.runs, 1);
    assert.equal(result.repeatsRefused, 3);
    assert.equal(result.steps, 4);
});

test("a real change resets the stuck counter", async () => {
    const provider = scripted([
        call("try_repro", attempt, "a"),
        call("try_repro", attempt, "b"),
        call("try_repro", attempt, "c"),
        call("try_repro", { ...attempt, wp: "6.6.1" }, "d"),
        call("try_repro", { ...attempt, wp: "6.6.1" }, "e"),
        { text: "Giving up.", toolCalls: [], usage: { input: 1, output: 1 } },
    ]);
    const result = await reproduce("report", { provider, run: fakeRun("not_reproduced") });
    assert.equal(result.stoppedBy, "gave_up");
    assert.equal(result.repeatsRefused, 3);
});
