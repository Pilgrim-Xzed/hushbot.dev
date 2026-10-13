<?php
/**
 * Plugin Name: Hush SEO fields
 * Plugin URI: https://github.com/Pilgrim-Xzed/hush
 * Description: Lets a connected Hush bot update the Yoast SEO and Rank Math title and description of posts through the REST API, under the same permission as editing the post.
 * Version: 0.1.0
 * Requires at least: 5.6
 * Requires PHP: 7.4
 * License: Apache-2.0
 *
 * Yoast SEO and Rank Math keep their title and description in post meta that
 * POST /wp/v2/posts cannot reach: Yoast's keys are protected (underscore) and
 * neither plugin registers them with show_in_rest. This plugin registers the
 * four keys for the REST API with an auth callback, so PATCH /wp/v2/posts/<id>
 * with { "meta": { ... } } updates them for a user who may edit that post.
 * It adds no endpoint, makes no outbound request and stores nothing of its own.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * The meta keys to expose, per SEO plugin, only while that plugin is active:
 * registering a field the site cannot render would let Hush "fix" nothing.
 *
 * @return string[]
 */
function hush_seo_fields_meta_keys() {
	$keys = array();
	if ( defined( 'WPSEO_VERSION' ) ) {
		$keys[] = '_yoast_wpseo_title';
		$keys[] = '_yoast_wpseo_metadesc';
	}
	if ( defined( 'RANK_MATH_VERSION' ) ) {
		$keys[] = 'rank_math_title';
		$keys[] = 'rank_math_description';
	}
	return $keys;
}

/**
 * Only a user who may edit the post may change its SEO fields; the Hush user
 * is an Author or Editor, so this is the post's own permission, nothing wider.
 *
 * @param bool   $allowed  Ignored: the capability decides.
 * @param string $meta_key Ignored.
 * @param int    $post_id  The post being edited.
 * @return bool
 */
function hush_seo_fields_auth( $allowed, $meta_key, $post_id ) {
	return current_user_can( 'edit_post', $post_id );
}

/**
 * Registers the keys for posts and pages. Runs late on init so the SEO plugin's
 * own registration (sanitize and auth filters) is already in place; this one
 * adds show_in_rest and the edit_post check on top, and keeps the field a plain
 * single string.
 */
function hush_seo_fields_register() {
	$keys = hush_seo_fields_meta_keys();
	if ( empty( $keys ) ) {
		return;
	}
	foreach ( array( 'post', 'page' ) as $post_type ) {
		foreach ( $keys as $key ) {
			register_post_meta(
				$post_type,
				$key,
				array(
					'type'              => 'string',
					'single'            => true,
					'show_in_rest'      => true,
					'sanitize_callback' => 'sanitize_text_field',
					'auth_callback'     => 'hush_seo_fields_auth',
				)
			);
		}
	}
}
add_action( 'init', 'hush_seo_fields_register', 20 );
