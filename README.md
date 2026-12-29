# repro-agent

[![Tests](https://github.com/jPdeveloper26/repro-agent/actions/workflows/tests.yml/badge.svg)](https://github.com/jPdeveloper26/repro-agent/actions/workflows/tests.yml)

An agent that turns a WordPress bug report into a verified [WordPress Playground](https://wordpress.org/playground/) blueprint: a one-click environment that shows the bug happening. Every reproduction is run for real before it is accepted, and the eval set checks each one against the release that fixed the bug.

> **How this was built:** Juan Mojica chose the problem and the checks that keep reproductions honest, based on years of triaging WordPress support tickets. Claude (Anthropic's AI model) wrote the code, the dataset reports and reference reproductions, and the tests, and Juan reviewed them.

```text
$ npm run check -- export-null-meta-value
PASS  export-null-meta-value (#64347)
      6.9: reproduced - TypeError: wp_is_valid_utf8(): Argument #1 ($bytes) must be of type string, null given, called in /wordpress/wp-admin/includes/export.php on line 246
      6.9.1: not_reproduced - Export finished, 16331 bytes of XML
```

That is the dataset's reference reproduction for [this report](examples/export-null-meta.md), run on the affected and the fixed release. Its shareable blueprint is [examples/export-null-meta.blueprint.json](examples/export-null-meta.blueprint.json). The agent's job is to produce the same kind of blueprint from the report alone:

```bash
npm run repro -- examples/export-null-meta.md
```

## Why

A bug report that says "Export crashes since 6.9" costs a maintainer time before any fixing starts: setting up the right version, guessing the conditions, confirming the symptom. A blueprint that reproduces the bug in one click removes that step. The hard part is trust. A model can easily write a check that says "reproduced" without testing anything, so this project is built around verification.

## How it works

```
bug report
  -> agent reads core source (read_core_file, search_core) of the version it suspects
  -> try_repro: setup steps + a PHP probe, run headless in Playground (about 10 s)
  -> adjust from the verdict, warnings and errors; repeat
  -> submit: run once more; accepted only if the verdict is "reproduced"
  -> blueprint.json + a playground.wordpress.net link that opens the verdict
```

An attempt has four parts:

| Field | Example |
|---|---|
| `wp` | `"6.9"` |
| `php` | `"8.3"` |
| `steps` | Blueprint steps before the probe, e.g. `writeFile` for an mu-plugin that runs on `plugins_loaded`, `setSiteOptions`, `installPlugin` |
| `probe` | PHP that runs after WordPress loads and calls `repro_result(true, "evidence")` or `repro_result(false, "what happened instead")` |

The probe runs inside a wrapper ([src/probe.ts](src/probe.ts)) that records PHP warnings, notices and fatal errors, with line numbers in the probe's own terms, so the agent sees what actually happened. An uncaught error is reported as a broken probe, not as a reproduction.

An attempt that already ran without reproducing is not run again: the agent is told which run it repeats and asked to change something. The first baseline showed why. Qwen3 8B sent the same failing attempt up to 16 times, using its whole budget. After three refused repeats in a row the case stops as "stuck": in the first rerun with the guard, the same model ignored 26 refusals in a row until it hit the turn limit. `--allow-repeats` restores the 0.1.0 behavior for comparisons.

### Keeping reproductions honest

- **Run, don't claim.** Only `submit` can finish the task, and it reruns the attempt. A "reproduced" from the model's own words counts for nothing.
- **No shortcuts.** Probes and setup steps that read the WordPress version or core source files are rejected before they run ([src/probe.ts](src/probe.ts)). This check is pattern-based, so it is a guard, not a proof.
- **Hidden check on the fixed release.** In the evals, the agent never learns which release fixed the bug. After it submits, the same blueprint is run on that release and must come back `not_reproduced`. A probe that always says "reproduced", or one that crashes on the fixed version, fails ([evals/grade.ts](evals/grade.ts)). The integration tests show both cases on real runs.

## Dataset

Ten real WordPress core bugs, each fixed in a point release. The reports are written for this dataset in a site owner's or developer's words; the ticket links go to the public discussion. Each has a reference reproduction.

| Case | Ticket | Affected | Fixed |
|---|---|---|---|
| `comment-author-unsaved-comment` | [#61681](https://core.trac.wordpress.org/ticket/61681) | 6.6 | 6.6.1 |
| `export-null-meta-value` | [#64347](https://core.trac.wordpress.org/ticket/64347) | 6.9 | 6.9.1 |
| `localize-script-early` | [#60862](https://core.trac.wordpress.org/ticket/60862) | 6.5.2 | 6.5.3 |
| `load-textdomain-null-domain` | [#60888](https://core.trac.wordpress.org/ticket/60888) | 6.5.2 | 6.5.3 |
| `rest-format-param-pages` | [#62646](https://core.trac.wordpress.org/ticket/62646) | 6.7.1 | 6.7.2 |
| `block-template-cpt-underscore` | [#62523](https://core.trac.wordpress.org/ticket/62523) | 6.7.1 | 6.7.2 |
| `rest-posts-sticky-first` | [#63307](https://core.trac.wordpress.org/ticket/63307) | 6.8 | 6.8.1 |
| `bulk-edit-resets-categories` | [#59837](https://core.trac.wordpress.org/ticket/59837) | 6.4 | 6.4.1 |
| `rest-index-site-logo` | [#59935](https://core.trac.wordpress.org/ticket/59935) | 6.4.1 | 6.4.2 |
| `theme-directory-ignores-later-filter` | [#59847](https://core.trac.wordpress.org/ticket/59847) | 6.4.1 | 6.4.2 |

`npm run check` runs every reference on both versions. Current result: **10/10** reproduce on the affected release and come back clean on the fixed one ([evals/results/check.txt](evals/results/check.txt)). Writing them caught three mistakes in the first drafts, now fixed: a check on the wrong script handle (WordPress stores jQuery's data on `jquery-core`), an admin helper that isn't loaded outside wp-admin, and a first theme repro that didn't trigger the bug at all.

### First baseline: Qwen3 8B

Run locally on CPU through Ollama: **resolved 0 of 10** ([write-up](evals/results/baseline-qwen3-8b.md)). Of 107 attempts it made, only 32 were different from an earlier one: in four cases it sent the same failing attempt 14 to 16 times. Its one accepted reproduction was a probe that never made the request it claimed to check, so it said "reproduced" on the fixed release too, and the hidden check rejected it. On version 0.2.1, which refuses repeated attempts, stops stuck loops and fixes four harness problems that run exposed, the same model **resolved 1 of 10** in half the time (2.4 hours instead of 4.7), with a genuine reproduction of the block template bug.

## Usage

Requires Node.js 22.18 or later.

```bash
npm install
cp .env.example .env              # add ANTHROPIC_API_KEY to use Claude

npm run repro -- report.md                    # Claude (default claude-sonnet-5-6)
npm run repro -- report.md --ollama qwen3:8b  # a local model through Ollama
```

Options: `--model <name>`, `--max-runs <n>` (default 15), `--out <dir>` (default `out/`), and `--download`.

WordPress releases are cached in `~/.cache/repro-agent` (set `REPRO_CACHE` to move it), downloaded once from the official build mirror on GitHub, so runs work without wordpress.org. With `--download`, Playground fetches WordPress from wordpress.org instead. Plugins and themes in `installPlugin` and `installTheme` steps always come from wordpress.org.

The output folder gets `blueprint.json` (open it in Playground, or use the printed link) and `transcript.json`.

## Evals

```bash
npm run check                          # verify the dataset's reference reproductions
npm run eval -- --ollama qwen3:8b      # score a model; results saved per case
npm run eval -- --model claude-sonnet-5-6 --cases export-null-meta-value
```

A case is **resolved** when the submitted blueprint was accepted and is clean on the hidden fixed release. Results are saved per case under `evals/results/<model>_v<version>/`, so interrupted runs pick up where they stopped (`--rerun` starts over) and a new version of the agent never reuses an old version's results.

## Tests

```bash
npm test                                         # unit tests, no network or Playground
REPRO_INTEGRATION=1 node --test test/integration.test.ts   # real Playground runs, about a minute
npm run typecheck
```

The integration test drives the agent loop with a scripted model through real runs: it searches core, makes a wrong attempt, submits the right one, and passes the hidden check.

## Limits

- The dataset covers PHP-level core bugs. Editor (JavaScript) bugs and anything that needs a browser are out of scope for now.
- Playground uses SQLite, not MySQL, so database-specific bugs may not reproduce.
- Probes run as a single CLI request. Bugs that depend on several requests, cookies or cron timing need extra setup, or don't fit.
- The shortcut check is pattern-based, so the hidden fixed-release check is the real safeguard, and it only exists for dataset cases. For a new report, read the probe before trusting the verdict.

## License

MIT
