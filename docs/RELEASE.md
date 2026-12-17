# Releasing ReelRoom

Same model as NikharAI: **the source stays private**, a small **public repo holds only the downloads**, and the
website is hosted separately.

| Piece | Where | Visible to the public? |
| --- | --- | --- |
| Source code | `paresh-112/reelroom` (private) | No |
| Website | Vercel (free Hobby plan), deployed from the private repo | Only the built, minified site, never source maps |
| Android app downloads | `paresh-112/reelroom-releases` (public, downloads only) | Yes: the APK, its checksum, `version.json` |
| Signing key | `~/.reelroom/` on your Mac (**back it up**) | Never |

## One-time setup

1. **Public releases repo.** On GitHub, signed in as **paresh-112**, create a **public** repo named
   `reelroom-releases` (empty). Copy `docs/releases-repo/README.md` and `SECURITY.md` into it, replace
   `{{SITE_URL}}` in the README with your Vercel address, and turn on **Settings › Code security › Private
   vulnerability reporting**.
2. **Nothing to log in to.** The app files are published by pushing them to that repo over your personal SSH key
   (the `github-personal` host), as `scripts/publish-downloads.sh` does. No GitHub CLI login or token is needed.
3. **Supabase** (free): create a project, copy the URL and the anon key. Optional: run the SQL in the README.
4. **Vercel** (free Hobby plan, no card):
   - *Add New › Project › Import* `paresh-112/reelroom` (allow the Vercel GitHub app on that one repo).
   - **Settings › Git › Production Branch = `prod`.** Every merge into `prod` deploys to production; other
     branches (like `develop`) get private preview links.
   - **Settings › Environment Variables** (Production and Preview): `SUPABASE_URL`, `SUPABASE_ANON_KEY`;
     optional `METERED_DOMAIN`, `METERED_API_KEY`. Sensitive is fine. Redeploy after changing them.
   - Optional: turn on **Deployment Protection** for Preview so only you can open preview links.
5. **Default branch.** On GitHub set `develop` as the default branch of the private repo.

The browser loads the Supabase URL and anon key from `/api/config`, so every visitor can see them by design. The
anon key is meant to be public; room privacy comes from host approval and encryption, not from hiding that key.
Never put a service-role / secret key in `SUPABASE_ANON_KEY` (the site refuses an `sb_secret_` key).

## Website release (automatic)

1. Work on a branch from `develop`, merge it into `develop` and check the preview link.
2. When happy, merge `develop` into `prod` (a pull request is fine). Vercel builds and publishes by itself.

## Android release (about 5 minutes)

The app does **not** have the website address built in. At launch it reads `site.json` from the public releases
repo (`https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/site.json`) and remembers the last
good address for offline starts. So the app can be released before the website exists, and the website can move
later without a new app version. Until `site.json` is published, the app shows "ReelRoom isn't ready yet".

1. Raise `versionCode` by one (and pick a `versionName`).
2. `scripts/build-apk.sh <versionName> <versionCode> "" "" "what's new"` (leave the site address empty).
3. `scripts/publish-downloads.sh` pushes `reelroom.apk`, `reelroom.apk.sha256` and `version.json` to the `main`
   branch of `reelroom-releases`. Friends' apps show **Update** by themselves, and the site's **Download** button
   points at `https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/reelroom.apk`.
   (Each version adds about 19 MB to that repo's history; that is fine for years of releases. If you prefer GitHub
   Releases, attach the same three files to a release and set `NEXT_PUBLIC_APK_URL` in Vercel.)
4. Delete the local copies: `rm -rf dist`.

### After the website is deployed (once, and again if the address ever changes)

Add `site.json` to the **main** branch of `reelroom-releases` with your address (see
`docs/releases-repo/site.json.example`):

```json
{ "siteUrl": "https://your-site.vercel.app" }
```

Only `https://` addresses are accepted, with no path. Apps pick it up the next time they start (GitHub caches
the file for about 5 minutes). The address is public by nature; it is just where the website lives.

## What is and isn't exposed

- **Code:** the private repo is invisible to others. Browsers must receive the site's JavaScript to run it, so
  the *compiled, minified* code can always be read by anyone who opens the site; source maps are turned off
  (`productionBrowserSourceMaps: false`), so the original code, comments and file layout are not published. The APK
  is minified and shrunk (R8) too.
- **Secrets:** none are in git (checked across the whole history: only `.env.example` files with empty
  values). Keys live in Vercel's settings and in `~/.reelroom/`.
- **Headers (on Vercel, or locally with `SECURE_HEADERS=1`):** strict Content-Security-Policy (scripts and
  connections only to this site and the Supabase realtime host), no framing, `Referrer-Policy: no-referrer` so
  a room link can't leak when someone taps another link, no sniffing, HSTS, and `noindex` + `no-store` on room
  pages.
- **Rooms:** see the *Security* section of the README (host approval, host-only removal, encrypted signaling).

## Before every release

- `npm audit --omit=dev` shows nothing serious.
- `git grep -nIE "(secret|token|password|api[_-]?key)"` finds no real values.
- `npm run build` passes; open the preview link and join a room as host and guest.
- The APK and the signing key are never committed.
