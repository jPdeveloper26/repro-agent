import type { BlueprintStep } from "../src/blueprint.ts";

// Real WordPress core bugs, each fixed in a point release. The agent sees only `report`.
// `affected` and `fixed` are hidden: an accepted repro must show the bug on the version the
// agent picks, and the same blueprint must come back clean on `fixed`.
// The reports are written for this dataset in a site owner's or developer's words; the ticket
// links point to the public discussion on core.trac.wordpress.org.

export interface EvalCase {
    id: string;
    ticket: number;
    affected: string;
    fixed: string;
    php: string;
    report: string;
    reference: { steps: BlueprintStep[]; probe: string };
}

export const CASES: EvalCase[] = [
    {
        id: "comment-author-unsaved-comment",
        ticket: 61681,
        affected: "6.6",
        fixed: "6.6.1",
        php: "8.2",
        report: `Since updating to WordPress 6.6, our comment preview feature crashes with a fatal error:
"Object of class WP_Comment could not be converted to string". The preview builds a WP_Comment
object for a comment that hasn't been saved yet and passes it to get_comment_author(). This
worked fine on 6.5.`,
        reference: {
            steps: [],
            probe: `$comment = new WP_Comment( (object) array( 'comment_author' => 'Ana' ) );
try {
    $name = get_comment_author( $comment );
    repro_result( false, "get_comment_author() returned '$name'" );
} catch ( \\Throwable $e ) {
    repro_result( true, get_class( $e ) . ': ' . $e->getMessage() );
}`,
        },
    },
    {
        id: "export-null-meta-value",
        ticket: 64347,
        affected: "6.9",
        fixed: "6.9.1",
        php: "8.3",
        report: `After the 6.9 update, Tools > Export stopped working on one of our sites. Choosing "All
content" and downloading the file gives a fatal TypeError instead of the XML. Other sites export
fine. The broken site is old and has some post meta rows written directly by a legacy plugin.`,
        reference: {
            steps: [],
            probe: `global $wpdb;
$post_id = wp_insert_post( array( 'post_title' => 'Has legacy meta', 'post_status' => 'publish' ) );
$wpdb->insert( $wpdb->postmeta, array( 'post_id' => $post_id, 'meta_key' => 'legacy_field', 'meta_value' => null ) );
require_once ABSPATH . 'wp-admin/includes/export.php';
ob_start();
try {
    export_wp( array( 'content' => 'all' ) );
    $xml = ob_get_clean();
    repro_result( false, 'Export finished, ' . strlen( $xml ) . ' bytes of XML' );
} catch ( \\Throwable $e ) {
    ob_end_clean();
    repro_result( true, get_class( $e ) . ': ' . $e->getMessage() );
}`,
        },
    },
    {
        id: "localize-script-early",
        ticket: 60862,
        affected: "6.5.2",
        fixed: "6.5.3",
        php: "8.2",
        report: `Our plugin calls wp_localize_script() for a registered handle on the plugins_loaded hook.
Since WordPress 6.5 the localized data never makes it to the page and a "called incorrectly"
notice shows up in the debug log. Nothing changed in the plugin.`,
        reference: {
            steps: [
                {
                    step: "writeFile",
                    path: "/wordpress/wp-content/mu-plugins/early-localize.php",
                    data: `<?php
add_action( 'plugins_loaded', function () {
    $GLOBALS['early_localize_result'] = wp_localize_script( 'wp-util', 'earlyData', array( 'answer' => 42 ) );
} );
`,
                },
            ],
            probe: `$scripts = wp_scripts();
$data = $scripts->get_data( 'wp-util', 'data' );
$warnings = array_filter( repro_warnings(), function ( $w ) { return false !== strpos( $w['message'] . $w['file'], 'script' ); } );
if ( false === strpos( (string) $data, 'earlyData' ) ) {
    repro_result( true, 'earlyData is missing from wp-util. Return value: ' . var_export( $GLOBALS['early_localize_result'] ?? null, true ) . '. Warnings: ' . wp_json_encode( array_values( $warnings ) ) );
} else {
    repro_result( false, 'earlyData was added to wp-util' );
}`,
        },
    },
    {
        id: "load-textdomain-null-domain",
        ticket: 60888,
        affected: "6.5.2",
        fixed: "6.5.3",
        php: "8.2",
        report: `A plugin we use calls load_plugin_textdomain() with a null text domain (a bug in the plugin,
we know). Before 6.5 this was harmless and simply loaded no translations. Since 6.5 the site
crashes with a fatal TypeError from the translation code. Could WordPress handle it the way it
used to?`,
        reference: {
            steps: [],
            probe: `$before = count( repro_warnings() );
try {
    $result = load_plugin_textdomain( null, false, 'some-plugin/languages' );
} catch ( \\Throwable $e ) {
    repro_result( true, get_class( $e ) . ': ' . $e->getMessage() );
    return;
}
$new = array_slice( repro_warnings(), $before );
if ( $new ) {
    repro_result( true, count( $new ) . ' PHP messages, first: ' . $new[0]['level'] . ': ' . $new[0]['message'] );
} else {
    repro_result( false, 'No PHP messages; load_plugin_textdomain() returned ' . var_export( $result, true ) );
}`,
        },
    },
    {
        id: "rest-format-param-pages",
        ticket: 62646,
        affected: "6.7.1",
        fixed: "6.7.2",
        php: "8.3",
        report: `Since 6.7 a headless frontend that sends ?format=standard on every REST collection request
gets a 500 error from /wp-json/wp/v2/pages.`,
        reference: {
            steps: [],
            probe: `wp_insert_post( array( 'post_title' => 'About', 'post_type' => 'page', 'post_status' => 'publish' ) );
$request = new WP_REST_Request( 'GET', '/wp/v2/pages' );
$request->set_param( 'format', 'standard' );
try {
    $response = rest_do_request( $request );
} catch ( \\Throwable $e ) {
    repro_result( true, get_class( $e ) . ': ' . $e->getMessage() );
    return;
}
$messages = array_filter( repro_warnings(), function ( $w ) { return 'Deprecated' !== $w['level']; } );
if ( $response->is_error() || $messages ) {
    repro_result( true, 'Status ' . $response->get_status() . '; ' . wp_json_encode( array_values( $messages ) ) );
} else {
    repro_result( false, 'Status ' . $response->get_status() . ' with ' . count( $response->get_data() ) . ' pages' );
}`,
        },
    },
    {
        id: "block-template-cpt-underscore",
        ticket: 62523,
        affected: "6.7.1",
        fixed: "6.7.2",
        php: "8.3",
        report: `register_block_template() refuses to register a single template for our custom post type
"event_listing". It returns a WP_Error saying template names must contain a namespace prefix, but ours has
one: "myplugin//single-event_listing". WordPress 6.7.1.`,
        reference: {
            steps: [],
            probe: `register_post_type( 'event_listing', array( 'public' => true ) );
$result = register_block_template( 'myplugin//single-event_listing', array(
    'title'   => 'Single event',
    'content' => '<!-- wp:post-title /-->',
) );
if ( is_wp_error( $result ) ) {
    repro_result( true, 'WP_Error: ' . $result->get_error_message() );
} else {
    repro_result( false, 'Registered ' . $result->id );
}`,
        },
    },
    {
        id: "rest-posts-sticky-first",
        ticket: 63307,
        affected: "6.8",
        fixed: "6.8.1",
        php: "8.3",
        report: `After updating to 6.8, our app's "latest posts" list from /wp-json/wp/v2/posts shows an old
sticky post at the top instead of the newest post. We never asked for sticky posts.`,
        reference: {
            steps: [],
            probe: `$old = wp_insert_post( array( 'post_title' => 'Old sticky', 'post_status' => 'publish', 'post_date' => '2020-01-01 10:00:00' ) );
wp_insert_post( array( 'post_title' => 'Brand new', 'post_status' => 'publish' ) );
stick_post( $old );
$response = rest_do_request( new WP_REST_Request( 'GET', '/wp/v2/posts' ) );
$first = $response->get_data()[0] ?? null;
if ( $first && (int) $first['id'] === (int) $old ) {
    repro_result( true, 'The sticky post from 2020 is first in /wp/v2/posts' );
} else {
    repro_result( false, 'First post: ' . ( $first ? $first['title']['rendered'] : 'none' ) );
}`,
        },
    },
    {
        id: "bulk-edit-resets-categories",
        ticket: 59837,
        affected: "6.4",
        fixed: "6.4.1",
        php: "8.2",
        report: `Since 6.4, using Bulk Edit on the Posts screen (for example only changing the author or
status) moves the selected posts to Uncategorized. Their existing categories are removed even
though we didn't touch the Categories box.`,
        reference: {
            steps: [],
            probe: `require_once ABSPATH . 'wp-admin/includes/post.php';
wp_set_current_user( 1 );
$news = wp_insert_term( 'News', 'category' )['term_id'];
$tips = wp_insert_term( 'Tips', 'category' )['term_id'];
$a = wp_insert_post( array( 'post_title' => 'A', 'post_status' => 'publish', 'post_category' => array( $news ) ) );
$b = wp_insert_post( array( 'post_title' => 'B', 'post_status' => 'publish', 'post_category' => array( $tips ) ) );
bulk_edit_posts( array(
    'post'          => array( $a, $b ),
    'post_type'     => 'post',
    '_status'       => 'publish',
    'post_author'   => -1,
    'comment_status'=> '',
    'ping_status'   => '',
    'post_category' => array( 0 ),
) );
$cats_a = wp_get_post_categories( $a );
$cats_b = wp_get_post_categories( $b );
if ( ! in_array( $news, $cats_a, true ) || ! in_array( $tips, $cats_b, true ) ) {
    repro_result( true, 'After bulk edit: A in ' . wp_json_encode( $cats_a ) . ', B in ' . wp_json_encode( $cats_b ) . " (expected $news and $tips)" );
} else {
    repro_result( false, 'Categories kept: A ' . wp_json_encode( $cats_a ) . ', B ' . wp_json_encode( $cats_b ) );
}`,
        },
    },
    {
        id: "rest-index-site-logo",
        ticket: 59935,
        affected: "6.4.1",
        fixed: "6.4.2",
        php: "8.2",
        report: `On 6.4.1 the site logo and site icon are missing from the REST API index when we request
them with _fields, e.g. /wp-json/?_fields=site_logo,site_icon,site_icon_url. The response comes
back without those fields. Our admin customization reads them to show the site icon.`,
        reference: {
            steps: [],
            probe: `$request = new WP_REST_Request( 'GET', '/' );
$request->set_param( '_fields', 'site_logo,site_icon,site_icon_url' );
$data = rest_get_server()->response_to_data( rest_do_request( $request ), false );
$data = rest_filter_response_fields( new WP_REST_Response( $data ), rest_get_server(), $request )->get_data();
$missing = array_diff( array( 'site_logo', 'site_icon', 'site_icon_url' ), array_keys( (array) $data ) );
if ( $missing ) {
    repro_result( true, 'Missing from the index: ' . implode( ', ', $missing ) );
} else {
    repro_result( false, 'Index has site_logo, site_icon and site_icon_url' );
}`,
        },
    },
    {
        id: "theme-directory-ignores-later-filter",
        ticket: 59847,
        affected: "6.4.1",
        fixed: "6.4.2",
        php: "8.2",
        report: `We use a small plugin that shows a different theme to some visitors by filtering
"stylesheet" and "template" on plugins_loaded. Since WordPress 6.4 those visitors get a broken
mix: the theme name is right, but files are loaded from the default theme's folder. It only
happens when another plugin calls get_stylesheet_directory() early, from an mu-plugin.`,
        reference: {
            steps: [
                {
                    step: "writeFile",
                    path: "/wordpress/wp-content/mu-plugins/early-theme-path.php",
                    data: `<?php
// Another plugin asks for the theme folder early.
add_action( 'muplugins_loaded', function () {
    get_stylesheet_directory();
} );
// The theme switcher plugin picks a different theme for this visitor.
add_action( 'plugins_loaded', function () {
    add_filter( 'stylesheet', function () { return 'twentytwentytwo'; } );
    add_filter( 'template', function () { return 'twentytwentytwo'; } );
} );
`,
                },
            ],
            probe: `$stylesheet = get_stylesheet();
$dir = basename( get_stylesheet_directory() );
if ( $dir !== $stylesheet ) {
    repro_result( true, "get_stylesheet() is $stylesheet but get_stylesheet_directory() points to $dir" );
} else {
    repro_result( false, "get_stylesheet_directory() points to $stylesheet" );
}`,
        },
    },
];
