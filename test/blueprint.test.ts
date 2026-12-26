import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBlueprint } from "@wp-playground/blueprints";
import { playgroundUrl, shareableBlueprint, setupBlueprint, validateAttempt, type Attempt } from "../src/blueprint.ts";
import { lintProbe, stripPhpTags, wrapProbe } from "../src/probe.ts";
import { toAttempt } from "../src/tools.ts";

const good: Attempt = { wp: "6.6", php: "8.2", steps: [], probe: "repro_result( true, 'x' );" };

test("a minimal attempt is valid", () => {
    assert.deepEqual(validateAttempt(good), []);
});

test("bad versions and missing repro_result are reported", () => {
    const problems = validateAttempt({ wp: "latest", php: "5.6", steps: [], probe: "echo 1;" });
    assert.equal(problems.length, 3);
    assert.match(problems.join("\n"), /WordPress version/);
    assert.match(problems.join("\n"), /"php" must be one of/);
    assert.match(problems.join("\n"), /never calls repro_result/);
});

test("probes that check the version or read core files are rejected", () => {
    for (const probe of [
        "repro_result( $wp_version === '6.6' );",
        "global $wp_version; repro_result( true );",
        "repro_result( get_bloginfo( 'version' ) === '6.6' );",
        "repro_result( str_contains( file_get_contents( ABSPATH . WPINC . '/comment-template.php' ), '(string)' ) );",
        "include ABSPATH . 'wp-includes/version.php'; repro_result( true );",
    ]) {
        assert.ok(lintProbe(probe), probe);
        assert.ok(validateAttempt({ ...good, probe }).length > 0, probe);
    }
    assert.equal(lintProbe("$post = get_post( 1 ); repro_result( null === $post, 'missing' );"), null);
});

test("setup steps are linted too", () => {
    const steps = [{ step: "runPHP", code: "<?php update_option( 'v', $GLOBALS['wp_version'] );" }];
    assert.match(validateAttempt({ ...good, steps }).join(), /version/);
});

test("unknown and unsupported steps are reported", () => {
    assert.match(validateAttempt({ ...good, steps: [{ step: "makeCoffee" }] }).join(), /Blueprint/);
    assert.match(validateAttempt({ ...good, steps: [{ step: "wp-cli", command: "wp option list" }] }).join(), /not supported/);
});

test("the probe wrapper loads WordPress and keeps the probe body once", () => {
    const php = wrapProbe("<?php\nrepro_result( true, 'yes' );\n?>");
    assert.ok(php.startsWith("<?php"));
    assert.equal(php.match(/<\?php/g)?.length, 1);
    assert.ok(php.includes("require_once '/wordpress/wp-load.php';"));
    assert.ok(php.indexOf("wp-load.php") < php.indexOf("repro_result( true, 'yes' );"));
    assert.equal(stripPhpTags("<?php echo 1; ?>"), "echo 1;");
});

test("the setup blueprint ends with the probe step", () => {
    const steps = setupBlueprint({ ...good, steps: [{ step: "setSiteOptions", options: { blogname: "X" } }] }).steps as Array<{ step: string }>;
    assert.deepEqual(steps.map((s) => s.step), ["setSiteOptions", "runPHP"]);
});

test("the shareable blueprint pins versions, opens the verdict, and round-trips through the link", () => {
    const blueprint = shareableBlueprint({ ...good, wp: "6.4.1" }, "Bug");
    assert.equal(blueprint.landingPage, "/repro-result.json");
    assert.match(String((blueprint.preferredVersions as { wp: string }).wp), /wordpress-6\.4\.1\.zip$/);
    const url = playgroundUrl(blueprint);
    assert.ok(url.startsWith("https://playground.wordpress.net/#"));
    assert.deepEqual(JSON.parse(decodeURIComponent(url.split("#")[1]!)), blueprint);
    assert.deepEqual(validateBlueprint(blueprint as never), { valid: true });
});

test("tool input with steps as a JSON string is accepted", () => {
    const attempt = toAttempt({ wp: "6.6", php: "8.2", steps: '[{"step":"setSiteOptions","options":{}}]', probe: "x" });
    assert.equal(attempt.steps.length, 1);
    assert.deepEqual(toAttempt({ wp: "6.6", probe: "x" }).steps, []);
});
