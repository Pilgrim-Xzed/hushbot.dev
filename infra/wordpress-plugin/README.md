# Hush SEO fields (WordPress companion plugin)

A single-file WordPress plugin that lets a connected Hush bot update the SEO title and
description of posts it published. Yoast SEO and Rank Math keep those in post meta that the
REST API does not expose, so without this plugin a fix to them is a handoff item in the
Feed with the text to paste; with it, the fix applies through `PATCH /wp/v2/posts/<id>`
under the same permission as editing the post. Nothing else about the connection changes:
publishing posts needs only WordPress's own application passwords
(see [docs/connections.md](../../docs/connections.md), "WordPress (self-hosted)").

## What it does

On `init` it registers these meta keys for posts and pages with `show_in_rest`, a
`sanitize_text_field` sanitizer and an auth callback that requires `edit_post` on that
post, only while the matching SEO plugin is active:

| SEO plugin | Keys |
| --- | --- |
| Yoast SEO (`WPSEO_VERSION`) | `_yoast_wpseo_title`, `_yoast_wpseo_metadesc` |
| Rank Math (`RANK_MATH_VERSION`) | `rank_math_title`, `rank_math_description` |

With neither active it registers nothing. It adds no endpoint, no option, no table, no
admin page and no outbound request, and it collects nothing. A Hush adapter can tell which
fields a site exposes from the `meta` object of `GET /wp/v2/posts/<id>?context=edit`.

## Install

Requires WordPress 5.6 or later (application passwords) over HTTPS, and PHP 7.4 or later.

1. Copy `hush-seo-fields.php` into `wp-content/plugins/` (a single-file plugin), or zip
   it and upload it under Plugins → Add New → Upload Plugin.
2. Activate **Hush SEO fields** under Plugins.
3. Make sure the WordPress user Hush connects as (Author or Editor) may edit the posts in
   question; an Author can only edit their own.

Nothing to configure. Deactivating or deleting the plugin removes the REST exposure and
nothing else: the meta belongs to the SEO plugin and stays.

## Security notes

- The permission is WordPress's own `edit_post` capability on the post being changed,
  checked by the auth callback; a user who cannot edit a post cannot change its SEO fields.
- Values are sanitized to plain text; the SEO plugin's own sanitizers, where registered,
  still run.
- The plugin never sees or stores the application password; that stays between WordPress
  and the Hush server, which holds it only as ciphertext.

Report vulnerabilities through the repository's private vulnerability reporting
(see `SECURITY.md` at the root).
