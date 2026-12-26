import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeProvider, ollamaProvider, type ChatMessage } from "../src/providers.ts";

const history: ChatMessage[] = [
    { role: "user", text: "Bug report" },
    { role: "assistant", text: "Trying.", toolCalls: [{ id: "t1", name: "try_repro", input: { wp: "6.6" } }] },
    { role: "tool", results: [{ id: "t1", name: "try_repro", text: "verdict: reproduced", isError: false }] },
];
const tools = [{ name: "try_repro", description: "Run", inputSchema: { type: "object" } }];

test("Claude messages use tool_use and tool_result blocks", async () => {
    let request: any;
    const client = {
        messages: {
            create: async (body: any) => {
                request = body;
                return {
                    content: [
                        { type: "text", text: "Done." },
                        { type: "tool_use", id: "t2", name: "submit", input: { wp: "6.6" } },
                    ],
                    usage: { input_tokens: 100, output_tokens: 20 },
                };
            },
        },
    };
    const reply = await claudeProvider("test-model", client as any).chat("system", history, tools);
    assert.equal(request.model, "test-model");
    assert.equal(request.tools[0].input_schema.type, "object");
    assert.deepEqual(request.messages[1].content[1], { type: "tool_use", id: "t1", name: "try_repro", input: { wp: "6.6" } });
    assert.equal(request.messages[2].content[0].type, "tool_result");
    assert.equal(request.messages[2].content[0].tool_use_id, "t1");
    assert.deepEqual(reply, { text: "Done.", toolCalls: [{ id: "t2", name: "submit", input: { wp: "6.6" } }], usage: { input: 100, output: 20 } });
});

test("Ollama messages use tool_calls and tool role messages", async () => {
    let body: any;
    const fetchImpl = (async (_url: string, init: { body: string }) => {
        body = JSON.parse(init.body);
        return new Response(
            JSON.stringify({
                message: { content: "", tool_calls: [{ function: { name: "submit", arguments: '{"wp":"6.6"}' } }] },
                prompt_eval_count: 50,
                eval_count: 7,
            }),
        );
    }) as unknown as typeof fetch;
    const reply = await ollamaProvider("qwen3:8b", { host: "http://ollama.test", fetchImpl }).chat("system", history, tools);
    assert.equal(body.model, "qwen3:8b");
    assert.equal(body.messages[0].role, "system");
    assert.deepEqual(body.messages[2].tool_calls, [{ function: { name: "try_repro", arguments: { wp: "6.6" } } }]);
    assert.deepEqual(body.messages[3], { role: "tool", tool_name: "try_repro", content: "verdict: reproduced" });
    assert.equal(body.tools[0].function.name, "try_repro");
    assert.equal(reply.toolCalls[0]!.name, "submit");
    assert.deepEqual(reply.toolCalls[0]!.input, { wp: "6.6" });
    assert.deepEqual(reply.usage, { input: 50, output: 7 });
});
