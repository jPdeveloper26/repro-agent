# Baseline: Qwen3 8B

**Result: resolved 0 of 10.** One reproduction was accepted, and the hidden check on the fixed release showed it was a false positive.

| Setting | Value |
|---|---|
| Model | `qwen3:8b` through Ollama, thinking off, temperature 0, 16k context |
| Hardware | Windows desktop, CPU only |
| Budget per case | 30 model turns, 15 Playground runs |
| Code | version 0.1.0, commit `ecd8af7` |
| Date | December 26-27, 2026 |
| Total time | 4.7 hours (11 to 45 minutes per case) |

Raw results, including every transcript, are in [`ollama_qwen3_8b_v0.1.0/`](ollama_qwen3_8b_v0.1.0/).

## Per case

| Case | Outcome | Runs | Minutes |
|---|---|---|---|
| `comment-author-unsaved-comment` | Gave up | 15 | 33 |
| `export-null-meta-value` | Gave up | 15 | 40 |
| `localize-script-early` | Gave up | 8 | 25 |
| `load-textdomain-null-domain` | Gave up | 7 | 12 |
| `rest-format-param-pages` | Gave up without running anything | 0 | 11 |
| `block-template-cpt-underscore` | Gave up | 15 | 38 |
| `rest-posts-sticky-first` | Gave up | 15 | 31 |
| `bulk-edit-resets-categories` | Stopped by a harness timeout (see below) | 9 | 45 |
| `rest-index-site-logo` | **Accepted, rejected by the hidden check** | 6 | 12 |
| `theme-directory-ignores-later-filter` | Gave up | 13 | 34 |

## What went wrong

**It repeated itself.** Across all cases the model made 107 `try_repro` and `submit` calls, and only 32 were different from an earlier one. In four cases it settled on a single attempt and sent it 14 to 16 times: for `comment-author-unsaved-comment` it built the comment with an array instead of an object, got the same TypeError every time, and submitted that unchanged attempt ten times in a row. The run result told it exactly what failed; it didn't use it.

**It wrote probes for an environment it didn't check.** The probe runs as a single CLI request, and the system prompt says so. Even so, two probes called methods on `$wp_rest_server`, which is empty in that context ("Call to a member function ... on null"), one checked whether it was "on the Posts screen", and one called `has_block_template()`, a function that doesn't exist.

**It searched instead of testing.** For `rest-format-param-pages` it searched core for the literal text `format=standard` in eleven WordPress versions, from 5.6 to 6.7, and stopped without running a single probe.

**It read its own errors as confirmation.** For `comment-author-unsaved-comment` its closing note says the probe "consistently resulted in a `TypeError` in WordPress 6.6, confirming the crash". The TypeError came from its own array mistake, not from `get_comment_author()`. For the theme case it wrote that the output "aligns with the bug report" while all twelve verdicts were `not_reproduced`. BrokenPress showed a similar pattern with this model: in 6 of 8 episodes it reported fixes it never made.

## The false positive

For `rest-index-site-logo` the model submitted this probe on 6.4.1:

```php
global $wp_rest_server;
if ($wp_rest_server) {
    $wp_rest_server->serve_request();
}
$site_logo = $wp_rest_server->response->data['site_logo'] ?? null;
// ... same for site_icon and site_icon_url
if ($site_logo === null && $site_icon === null && $site_icon_url === null) {
    repro_result(true, 'site_logo, site_icon, and site_icon_url are missing from the response');
}
```

`$wp_rest_server` is empty, so no request is ever made and all three values are always null: the probe says "reproduced" whatever the code does. The run accepted it, because accepting is only about the verdict. The hidden check then ran the same blueprint on 6.4.2, where the bug is fixed, and it still said "reproduced", so the case was scored as not resolved. This is exactly the failure that check exists for. Without it, the baseline would have reported 1 of 10.

## Problems in the harness

The run also exposed four problems in the harness itself. They are fixed in the next version, and the baseline above is reported as it ran.

- **Timeout on slow responses.** Node's `fetch` gives up on a response after 5 minutes. On CPU, one long turn took longer, and `bulk-edit-resets-categories` ended with "fetch failed" after 9 runs.
- **Version names.** The model asked for "6.5.0", which failed because the release tag is "6.5", and for "6.5.1", a version that was never released, which gave an unclear error.
- **Reversed line ranges.** When the model asked `read_core_file` for an end line before the start line, it got an empty range ("lines 380-250").
- **Error locations.** PHP errors in the probe pointed to Playground's internal `eval.php` line numbers rather than to the probe's own lines.

## Rerun on version 0.2.1

Version 0.2.1 refuses an attempt that already ran without reproducing, stops a case after three refused repeats in a row ("stuck"), and fixes the four harness problems above. Same model, same settings ([results](ollama_qwen3_8b_v0.2.1/)):

| | 0.1.0 | 0.2.1 |
|---|---|---|
| Resolved | 0 of 10 | **1 of 10** |
| False positives caught by the hidden check | 1 | 0 |
| Total time | 4.7 hours | 2.4 hours |
| Cases ended as stuck | (no such stop) | 7 |

The resolved case is `block-template-cpt-underscore`. The probe registers `myplugin//single-event_listing` through the block template registry on 6.7.1, gets the real error ("Template names must contain a namespace prefix"), and the same blueprint registers the template fine on 6.7.2. In the first run the model spent all 15 runs on a probe that called a function that doesn't exist.

Two cautions. One resolved case is too few to credit any single change: the clearer error locations, the refusals and plain variation in what the model writes could each explain it. And seven of ten cases ended as stuck, so the model still doesn't use feedback well. What 0.2.1 clearly changes is cost: half the time for the same model, because loops end after three refusals instead of running to the limit.

## Next

The useful comparison now is a stronger model on the same ten cases. Qwen3 8B mostly fails at writing a probe that works and at changing course after an error, and the harness can't fix that for it.
