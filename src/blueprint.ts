import { validateBlueprint } from "@wp-playground/blueprints";
import { RESULT_FILE, lintProbe, wrapProbe } from "./probe.ts";
import { isValidVersion } from "./wordpress.ts";

export type BlueprintStep = { step: string } & Record<string, unknown>;

// One reproduction attempt: the environment, the setup steps, and the probe that checks for the bug.
export interface Attempt {
    wp: string;
    php: string;
    steps: BlueprintStep[];
    probe: string;
}

export const PHP_VERSIONS = ["7.4", "8.0", "8.1", "8.2", "8.3", "8.4"];

// Steps that need the network (wp-cli downloads its phar) are left out so attempts
// also run offline; plugins and themes still install from wordpress.org.
const BLOCKED_STEPS = new Set(["wp-cli", "importWordPressFiles", "resetData"]);

export function setupBlueprint(attempt: Attempt): Record<string, unknown> {
    return { steps: [...attempt.steps, { step: "runPHP", code: wrapProbe(attempt.probe) }] };
}

// The blueprint a person can run on their own: it pins the versions, logs in,
// and opens the probe's verdict when Playground finishes.
export function shareableBlueprint(attempt: Attempt, title?: string): Record<string, unknown> {
    return {
        $schema: "https://playground.wordpress.net/blueprint-schema.json",
        ...(title ? { meta: { title, author: "repro-agent" } } : {}),
        // An exact release loads through Playground's proxy, which works for older versions too.
        preferredVersions: { php: attempt.php, wp: `https://playground.wordpress.net/plugin-proxy.php?url=https://wordpress.org/wordpress-${attempt.wp}.zip` },
        landingPage: RESULT_FILE.replace("/wordpress", ""),
        login: true,
        ...setupBlueprint(attempt),
    };
}

export function validateAttempt(attempt: Attempt): string[] {
    const problems: string[] = [];
    if (!isValidVersion(attempt.wp)) problems.push(`"wp" must be a WordPress version like "6.6" or "6.6.1", got "${attempt.wp}".`);
    if (!PHP_VERSIONS.includes(attempt.php)) problems.push(`"php" must be one of ${PHP_VERSIONS.join(", ")}, got "${attempt.php}".`);
    if (typeof attempt.probe !== "string" || !attempt.probe.trim()) problems.push(`"probe" must be PHP code that calls repro_result().`);
    else if (!attempt.probe.includes("repro_result")) problems.push(`The probe never calls repro_result(true|false, "evidence").`);
    if (!Array.isArray(attempt.steps)) problems.push(`"steps" must be an array of Blueprint steps.`);

    const allCode = [attempt.probe ?? "", ...(attempt.steps ?? []).map((step) => JSON.stringify(step))].join("\n");
    const lint = lintProbe(allCode);
    if (lint) problems.push(lint);
    if (problems.length) return problems;

    for (const [index, step] of attempt.steps.entries()) {
        if (!step || typeof step.step !== "string") problems.push(`steps[${index}] needs a "step" name.`);
        else if (BLOCKED_STEPS.has(step.step)) problems.push(`steps[${index}]: the "${step.step}" step is not supported here; use runPHP instead.`);
    }
    if (problems.length) return problems;

    const result = validateBlueprint(setupBlueprint(attempt) as never);
    if (!result.valid) {
        for (const error of result.errors ?? []) {
            problems.push(`Blueprint ${error.instancePath || "/"}: ${error.message ?? "invalid"}${error.params ? ` ${JSON.stringify(error.params)}` : ""}`);
        }
    }
    return problems;
}

export function playgroundUrl(blueprint: Record<string, unknown>): string {
    return `https://playground.wordpress.net/#${encodeURIComponent(JSON.stringify(blueprint))}`;
}
