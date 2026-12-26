// End-to-end through real WordPress Playground runs (about a minute). Run with:
//   REPRO_INTEGRATION=1 node --test test/integration.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { reproduce } from "../src/agent.ts";
import { runAttempt } from "../src/harness.ts";
import type { ChatReply, Provider } from "../src/providers.ts";
import { CASES } from "../evals/cases.ts";
import { score } from "../evals/grade.ts";

const enabled = process.env.REPRO_INTEGRATION === "1";
const c = CASES.find((item) => item.id === "comment-author-unsaved-comment")!;

function scripted(replies: ChatReply[]): Provider {
    let index = 0;
    return { label: "scripted", chat: async () => replies[index++] ?? { text: "out of replies", toolCalls: [], usage: { input: 0, output: 0 } } };
}
const call = (id: string, name: string, input: Record<string, unknown>): ChatReply => ({ text: "", toolCalls: [{ id, name, input }], usage: { input: 0, output: 0 } });

test("a scripted agent reads core, misses once, then reproduces and passes the hidden check", { skip: !enabled, timeout: 300_000 }, async () => {
    const tools: string[] = [];
    const agent = await reproduce(c.report, {
        provider: scripted([
            call("1", "search_core", { wp: c.affected, pattern: "function get_comment_author(", path: "wp-includes" }),
            call("2", "read_core_file", { wp: c.affected, path: "wp-includes/comment-template.php", start_line: 20, end_line: 40 }),
            // A probe that checks the wrong thing: a saved comment works fine.
            call("3", "try_repro", {
                wp: c.affected,
                php: c.php,
                steps: [],
                probe: "$id = wp_insert_comment( array( 'comment_author' => 'Ana', 'comment_post_ID' => 1 ) ); repro_result( 'Ana' !== get_comment_author( get_comment( $id ) ), 'saved comment' );",
            }),
            call("4", "submit", { wp: c.affected, php: c.php, ...c.reference, summary: "Unsaved WP_Comment objects crash get_comment_author()." }),
        ]),
        onEvent: (event) => {
            if (event.type === "tool") tools.push(`${event.name}: ${/verdict: (\w+)/.exec(event.result)?.[1] ?? event.result}`);
        },
    });

    assert.match(tools[0]!, /wp-includes\/comment-template\.php:\d+: function get_comment_author\(/);
    assert.match(tools[1]!, /lines 20-40/);
    assert.equal(tools[2], "try_repro: not_reproduced");
    assert.equal(agent.stoppedBy, "accepted");

    const fixedRun = await runAttempt({ ...agent.accepted!.submission, wp: c.fixed });
    assert.deepEqual(score(agent, fixedRun).resolved, true);
});

test("a probe that always says reproduced is caught on the fixed version", { skip: !enabled, timeout: 120_000 }, async () => {
    const always = { php: c.php, steps: [], probe: "repro_result( true, 'always' );" };
    const affected = await runAttempt({ ...always, wp: c.affected });
    const fixed = await runAttempt({ ...always, wp: c.fixed });
    assert.equal(affected.verdict, "reproduced");
    const accepted = { accepted: { submission: { ...always, wp: c.affected, summary: "" }, result: affected } };
    assert.equal(score(accepted, fixed).resolved, false);
});

test("an uncaught error in the probe is reported as a broken probe, with the error", { skip: !enabled, timeout: 120_000 }, async () => {
    const result = await runAttempt({ wp: c.affected, php: c.php, steps: [], probe: "undefined_function_xyz(); repro_result( true );" });
    assert.equal(result.verdict, "probe_crashed");
    assert.match(result.error ?? "", /undefined_function_xyz/);
});

test("a failing setup step is reported as setup_failed with the Playground log", { skip: !enabled, timeout: 120_000 }, async () => {
    const result = await runAttempt({ wp: c.affected, php: c.php, steps: [{ step: "activatePlugin", pluginPath: "does-not-exist/does-not-exist.php" }], probe: "repro_result( true );" });
    assert.equal(result.verdict, "setup_failed");
    assert.ok(result.log && result.log.length > 0);
});
