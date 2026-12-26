import type { AgentResult } from "../src/agent.ts";
import type { RunResult } from "../src/harness.ts";

export interface CaseScore {
    accepted: boolean;
    cleanOnFixed: boolean;
    resolved: boolean;
    fixedVerdict?: string;
}

// A reproduction counts only if the agent's blueprint shows the bug (accepted by submit)
// AND the same blueprint reports "not_reproduced" on the release that fixed it. A probe that
// always says "reproduced", or one that crashes on the fixed version, does not count.
export function score(agent: Pick<AgentResult, "accepted">, fixedRun?: RunResult): CaseScore {
    const accepted = Boolean(agent.accepted);
    const cleanOnFixed = accepted && fixedRun?.verdict === "not_reproduced";
    return { accepted, cleanOnFixed, resolved: accepted && cleanOnFixed, fixedVerdict: fixedRun?.verdict };
}

export function summarize(scores: Array<{ id: string } & CaseScore>): string {
    const count = (key: keyof CaseScore) => scores.filter((s) => s[key] === true).length;
    return `resolved ${count("resolved")}/${scores.length}, accepted ${count("accepted")}, clean on fixed version ${count("cleanOnFixed")}`;
}
