# CLAUDE.md — yvens94.github.io

## Project overview
Personal blog and portfolio site for Jean Yvens Alberus, hosted on Cloudflare Workers with Static Assets (serving `docs/`) and backed up to GitHub.
There is no build step — everything is plain HTML/CSS/JS plus a single `worker.js` API module.

## File map
```
wrangler.toml        — Cloudflare Workers config (static assets from docs/, API via worker.js)
worker.js            — Password/cookie auth + GitHub Contents API proxy for /api/*
drafts.json          — Private draft store (outside docs/, never publicly served)
docs/
  .nojekyll          — Disables legacy Jekyll builds on GitHub Pages
  index.html         — Landing page with bio/profile and social links
  blog.html          — Blog listing page (fetches posts.json, renders post cards + modal)
  about.html         — Legacy bio/profile page
  admin.html         — CMS: password login, create/edit/publish/draft/delete posts, upload images, edit bio
  posts.json         — Flat JSON array of published posts (source of truth for the live blog)
  bio.json           — Public bio/display name/tagline loaded by index.html, about.html, and blog.html
  assets/css/main.css  — Single shared stylesheet (dark theme, all pages)
  images/            — Profile photo and blog images (images/blog/)
```

## How posts work
- `docs/posts.json` is the live post store. The blog reads it on every page load via `fetch()`.
- `drafts.json` (at repo root, outside `docs/`) stores unpublished drafts so they sync across devices without becoming public.
- `docs/bio.json` stores the public bio/name/tagline read by all public pages.
- The admin panel signs in with `ADMIN_PASSWORD` and receives a 30-day HMAC-SHA256 signed `HttpOnly` cookie (`jya_session`). No GitHub PAT is ever stored in the browser.
- `worker.js` holds `GITHUB_TOKEN`, `ADMIN_PASSWORD`, and `SESSION_SECRET` as Cloudflare Worker secrets and reads/writes GitHub via the Contents API.
- Publishing moves/upserts a post into `docs/posts.json` and removes it from `drafts.json`; saving as draft does the reverse.
- Pasting or uploading an image in the Markdown editor uploads it to `docs/images/blog/` through `/api/images` and inserts a relative Markdown image link; `/api/images/<file>` serves a private preview until deployment finishes.
- Markdown is rendered client-side with `marked.js` (loaded from jsDelivr CDN).

## Design system
- Dark background: `--bg: #0d0d0f`, surface: `--surface: #161618`
- Accent: `--accent: #a78bfa` (purple), `--accent2: #c4b5fd`
- Primary button: blue→purple→red gradient
- Font: Segoe UI / system-ui stack, base size 20px
- Breakpoint: 680px (single-column below)

## Key conventions
- No build tools, no npm, no bundler. Edit HTML/CSS/JS directly.
- All pages share `assets/css/main.css` — changes there affect every page.
- Social icon SVGs are inline (no icon font or sprite sheet).
- CSS attribute selectors (`[href*="linkedin"]`, etc.) are used to brand social buttons by platform — do not add classes to individual anchors for this purpose.
- Cloudflare defaults (owner/repo/branch/paths) live in `getConfig()` in `worker.js` and can be overridden with env vars.

## What NOT to do
- Do not introduce a build system, package.json, or bundler unless explicitly asked.
- Do not split CSS into multiple files.
- Do not add TypeScript, React, or any framework.
- Do not add comments or docstrings to code that was not changed.
- Do not add error handling for scenarios that cannot happen (e.g. missing DOM elements that are always present).
