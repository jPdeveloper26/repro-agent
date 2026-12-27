import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeLocation, wrapProbe } from "../src/probe.ts";
import { normalizeVersion } from "../src/wordpress.ts";
import { attemptKey } from "../src/tools.ts";

test("x.y.0 is the x.y release", () => {
    assert.equal(normalizeVersion("6.5.0"), "6.5");
    assert.equal(normalizeVersion(" 6.5 "), "6.5");
    assert.equal(normalizeVersion("6.5.2"), "6.5.2");
    assert.equal(normalizeVersion("6.10.0"), "6.10");
    assert.equal(attemptKey({ wp: "6.5.0", php: "8.2", steps: [], probe: "a" }), attemptKey({ wp: "6.5", php: "8.2", steps: [], probe: " a " }));
});

test("eval.php line numbers become probe line numbers", () => {
    const lines = wrapProbe("first();\nsecond();").split("\n");
    const second = lines.indexOf("second();") + 1;
    assert.equal(probeLocation("/internal/eval.php", second), "probe line 2");
    assert.equal(probeLocation("/internal/eval.php", 3), "the probe wrapper");
    assert.equal(probeLocation("wp-includes/class-wp-comment.php", 216), "wp-includes/class-wp-comment.php:216");
    assert.equal(probeLocation(undefined, undefined), undefined);
});

test("read_core_file ignores an end line before the start line", async () => {
    const cache = join(tmpdir(), `repro-cache-test-${process.pid}`);
    const root = join(cache, "wordpress", "6.6");
    mkdirSync(join(root, "wp-includes"), { recursive: true });
    writeFileSync(join(root, "wp-includes", "version.php"), "<?php\n$wp_version = '6.6';\n");
    writeFileSync(join(root, "wp-includes", "x.php"), Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join("\n"));
    process.env.REPRO_CACHE = cache;
    const { readCoreFile } = await import("../src/core-source.ts");
    const text = await readCoreFile("6.6", "wp-includes/x.php", 380, 250);
    assert.match(text, /lines 380-400 of 400/);
    assert.match(text, /line 400$/);
    assert.match(await readCoreFile("6.6", "wp-includes/x.php", 900), /has only 400 lines/);
});
