import type { RunOptions, RunResult } from "./harness.ts";
import { SYSTEM_PROMPT } from "./prompt.ts";
import type { ChatMessage, Provider } from "./providers.ts";
import { createToolHandler, type Runner, type Submission, TOOLS } from "./tools.ts";

export interface AgentOptions {
    provider: Provider;
    maxSteps?: number;
    maxRuns?: number;
    allowRepeats?: boolean;
    // Stop a case after this many refused repeats in a row (default 3).
    maxConsecutiveRepeats?: number;
    maxInputTokens?: number;
    run?: Runner;
    runOptions?: RunOptions;
    onEvent?: (event: AgentEvent) => void;
}

export type AgentEvent =
    | { type: "text"; text: string }
    | { type: "tool"; name: string; input: Record<string, unknown>; result: string; isError: boolean };

export interface AgentResult {
    accepted?: { submission: Submission; result: RunResult };
    finalText: string;
    steps: number;
    runs: number;
    repeatsRefused: number;
    stoppedBy: "accepted" | "gave_up" | "stuck" | "max_steps" | "token_budget" | "provider_error";
    usage: { input: number; output: number };
    transcript: ChatMessage[];
}

export async function reproduce(report: string, options: AgentOptions): Promise<AgentResult> {
    const maxSteps = options.maxSteps ?? 30;
    const maxInputTokens = options.maxInputTokens ?? 600_000;
    const tools = createToolHandler({ run: options.run, runOptions: options.runOptions, maxRuns: options.maxRuns, allowRepeats: options.allowRepeats });
    const usage = { input: 0, output: 0 };
    const messages: ChatMessage[] = [{ role: "user", text: `Bug report:\n\n${report.trim()}` }];
    let finalText = "";

    const done = (stoppedBy: AgentResult["stoppedBy"], steps: number): AgentResult => ({
        accepted: tools.state.accepted,
        finalText,
        steps,
        runs: tools.state.runs,
        repeatsRefused: tools.state.repeatsRefused,
        stoppedBy,
        usage,
        transcript: messages,
    });

    for (let step = 1; step <= maxSteps; step++) {
        let reply;
        try {
            reply = await options.provider.chat(SYSTEM_PROMPT, messages, TOOLS);
        } catch (error) {
            finalText = `Model error: ${error instanceof Error ? error.message : String(error)}`;
            return done("provider_error", step);
        }
        usage.input += reply.usage.input;
        usage.output += reply.usage.output;
        if (reply.text) {
            finalText = reply.text;
            options.onEvent?.({ type: "text", text: reply.text });
        }
        messages.push({ role: "assistant", text: reply.text, toolCalls: reply.toolCalls });

        if (!reply.toolCalls.length) return done("gave_up", step);

        const results = [];
        for (const call of reply.toolCalls) {
            const result = await tools.handle(call.name, call.input);
            options.onEvent?.({ type: "tool", name: call.name, input: call.input, result: result.text, isError: result.isError });
            results.push({ id: call.id, name: call.name, ...result });
            if (tools.state.accepted) break;
        }
        messages.push({ role: "tool", results });

        if (tools.state.accepted) return done("accepted", step);
        if (tools.state.consecutiveRefusals >= (options.maxConsecutiveRepeats ?? 3)) return done("stuck", step);
        if (usage.input > maxInputTokens) return done("token_budget", step);
    }
    return done("max_steps", maxSteps);
}
