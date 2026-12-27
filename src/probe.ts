// The probe is the PHP the agent writes to check for the bug. It runs inside this wrapper,
// which loads WordPress, records PHP warnings and fatal errors, and writes the verdict to
// /wordpress/repro-result.json (and /out/result.json when the harness mounts /out).

export const RESULT_FILE = "/wordpress/repro-result.json";

// Checks that would make a probe pass on the affected version and fail on the fixed one
// without looking at the bug at all: reading the version number or the core source.
const FORBIDDEN: Array<[RegExp, string]> = [
    [/\$wp_version|wp_version['"]|get_bloginfo\s*\(\s*['"]version['"]/i, "reads the WordPress version"],
    [/version\.php/i, "reads version.php"],
    [/wp_get_wp_version\s*\(/i, "reads the WordPress version"],
    [
        /\b(file_get_contents|file|fopen|readfile|highlight_file|show_source|md5_file|sha1_file|filesize|filemtime)\s*\([^;]*(wp-includes|wp-admin|ABSPATH|WPINC)/i,
        "reads WordPress core files",
    ],
    [/\bReflection(Function|Method|Class)\b[^;]*->(getStartLine|getEndLine|getFileName)/i, "inspects core source locations"],
];

export function lintProbe(code: string): string | null {
    for (const [pattern, reason] of FORBIDDEN) {
        if (pattern.test(code)) {
            return `The probe ${reason}. Probes must check the behavior the report describes, not which version or code is installed.`;
        }
    }
    return null;
}

export function stripPhpTags(code: string): string {
    return code
        .trim()
        .replace(/^<\?php\s*/i, "")
        .replace(/\?>\s*$/, "")
        .trim();
}

export function wrapProbe(probe: string): string {
    const body = stripPhpTags(probe);
    return `<?php
$GLOBALS['__repro'] = array( 'warnings' => array(), 'done' => false );
ob_start();

function repro_warnings() {
    return $GLOBALS['__repro']['warnings'];
}

function __repro_write( $data ) {
    if ( $GLOBALS['__repro']['done'] ) {
        return;
    }
    $GLOBALS['__repro']['done'] = true;
    $output = ob_get_level() ? ob_get_contents() : '';
    $data['warnings'] = array_slice( $GLOBALS['__repro']['warnings'], 0, 20 );
    $data['output'] = substr( (string) $output, 0, 2000 );
    $data['wp'] = isset( $GLOBALS['wp_version'] ) ? $GLOBALS['wp_version'] : null;
    $data['php'] = PHP_VERSION;
    $json = json_encode( $data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR );
    @file_put_contents( '${RESULT_FILE}', $json );
    if ( is_dir( '/out' ) ) {
        @file_put_contents( '/out/result.json', $json );
    }
}

function repro_result( $reproduced, $evidence = '' ) {
    __repro_write( array(
        'verdict'  => $reproduced ? 'reproduced' : 'not_reproduced',
        'evidence' => (string) $evidence,
    ) );
}

set_error_handler( function ( $level, $message, $file, $line ) {
    if ( ! ( error_reporting() & $level ) ) {
        return false;
    }
    // Playground's own wp-config.php redefines a few constants; that noise is not the bug.
    if ( 0 === strpos( $message, 'Constant ' ) && 'wp-config.php' === basename( (string) $file ) ) {
        return true;
    }
    $names = array(
        E_WARNING => 'Warning', E_NOTICE => 'Notice', E_DEPRECATED => 'Deprecated',
        E_USER_WARNING => 'Warning', E_USER_NOTICE => 'Notice', E_USER_DEPRECATED => 'Deprecated',
        E_USER_ERROR => 'Error',
    );
    $GLOBALS['__repro']['warnings'][] = array(
        'level'   => isset( $names[ $level ] ) ? $names[ $level ] : (string) $level,
        'message' => $message,
        'file'    => str_replace( '/wordpress/', '', (string) $file ),
        'line'    => $line,
    );
    return true;
} );

register_shutdown_function( function () {
    if ( $GLOBALS['__repro']['done'] ) {
        return;
    }
    $error = error_get_last();
    if ( $error && in_array( $error['type'], array( E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR ), true ) ) {
        __repro_write( array(
            'verdict' => 'probe_crashed',
            'error'   => $error['message'],
            'file'    => str_replace( '/wordpress/', '', (string) $error['file'] ),
            'line'    => $error['line'],
        ) );
        return;
    }
    __repro_write( array(
        'verdict' => 'no_verdict',
        'error'   => 'The probe finished without calling repro_result().',
    ) );
} );

require_once '/wordpress/wp-load.php';

try {
${body}
} catch ( \\Throwable $e ) {
    __repro_write( array(
        'verdict' => 'probe_crashed',
        'error'   => get_class( $e ) . ': ' . $e->getMessage(),
        'file'    => str_replace( '/wordpress/', '', (string) $e->getFile() ),
        'line'    => $e->getLine(),
    ) );
}
`;
}

// Playground runs the wrapper as /internal/eval.php, so PHP reports wrapper line numbers.
// This turns them into the probe's own line numbers.
export function probeLocation(file: string | undefined, line: number | undefined): string | undefined {
    if (!file || line == null) return file ? file : undefined;
    if (!/eval\.php$/.test(file)) return `${file}:${line}`;
    const marker = "__REPRO_PROBE_BODY__";
    const offset = wrapProbe(marker).split("\n").indexOf(marker);
    const probeLine = line - offset;
    return probeLine >= 1 ? `probe line ${probeLine}` : "the probe wrapper";
}
