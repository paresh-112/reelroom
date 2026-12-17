# ReelRoom: rules for Claude

Read this before committing, pushing, deploying, adding environment variables or testing in a browser.
Branch and release flow: `.claude/skills/git-branching`. Free-only services: `.claude/skills/free-services-only`.

## GitHub account: paresh-112 only

All work in this repo is committed and pushed as **paresh-112**, never the work account (`paresh.encodedots`,
`pareshencodedots-gif`). This applies to this repo only: don't change the global git config or `gh` login.

- Author (set in this repo's local git config):
  ```bash
  git config --local user.name "paresh-112"
  git config --local user.email "149666547+paresh-112@users.noreply.github.com"
  ```
- Push over SSH with the personal key. `origin` is `git@github-personal:paresh-112/reelroom.git`
  (`github-personal` is the SSH host in `~/.ssh/config`).
- Check before every commit and push:
  ```bash
  git config user.email               # must be 149666547+paresh-112@users.noreply.github.com
  git remote get-url origin           # must start with git@github-personal:
  ssh -T git@github-personal          # must say "Hi paresh-112!"
  ```
- Don't push over HTTPS or with `gh`: those use the work account.
- Use only the GitHub noreply email above. `paresh.prajapti1032@gmail.com` (in older history) isn't linked to the
  paresh-112 account, and Vercel refuses to deploy commits authored with it.

## Commit messages: no author of any kind

- **Never put an author in a commit message** in this repo or in `reelroom1`: no `Co-Authored-By:`, `Signed-off-by:`,
  `Author:` or any other trailer, and no names, emails or "by Claude" notes in the subject or body. The only author is
  git's own author field, set from the local config above.
  Vercel's free Hobby plan only builds commits whose authors all own the Vercel project; a Claude co-author makes the
  deploy fail with "Commit author doesn't have access". The same error appears when the author email isn't linked to
  paresh-112 (see above).
- No "Generated with Claude Code" lines in pull request descriptions either.
- Style: a short imperative subject line (about 72 characters at most), a blank line, then a body explaining what
  changed and why. Releases into `prod` start with `Release: `.

## Where the live site comes from

- The live site https://reelroom1.vercel.app deploys from the **private repo `paresh-112/reelroom1`, branch `main`**,
  not from this repo. reelroom1 is a plain copy of this repo's `prod` with its own unrelated history.
- To release: follow `git-branching` (feature branch → `develop` → `prod`), then copy `prod` to reelroom1 as one new
  commit on top of its `main` (no force-push, no co-author):
  ```bash
  git fetch origin prod
  git fetch git@github-personal:paresh-112/reelroom1.git main:refs/remotes/reelroom1/main
  C=$(git commit-tree "$(git rev-parse origin/prod^{tree})" -p reelroom1/main -m "Release: <what changed>")
  git diff --stat reelroom1/main "$C"   # check it's only the expected files
  git push git@github-personal:paresh-112/reelroom1.git "${C}:refs/heads/main"
  # Always write "${C}:refs/…" (braces, in quotes). In zsh, an unquoted $C:refs is read as the ":r" modifier
  # ("remove extension") and the push fails with "src refspec … does not match any".
  ```
- Redeploying an old deployment in Vercel rebuilds its old code. To ship new code, push to reelroom1 `main` (or
  Deployments → Create Deployment → `main`).

## Environment variables

Names are **plain, with no `NEXT_PUBLIC_` prefix**. The server reads them, and the browser gets what it needs from an
API route at runtime. Vercel can then mark them Sensitive (it refuses `NEXT_PUBLIC_*` variables marked Sensitive).

| Name | What | Where it's read |
| --- | --- | --- |
| `SUPABASE_URL` | Supabase Project URL | `src/lib/supabaseEnv.ts`, `next.config.ts` (security headers) |
| `SUPABASE_ANON_KEY` | Supabase anon / publishable key (`sb_publishable_...`), never `sb_secret_` | `src/lib/supabaseEnv.ts` |
| `METERED_DOMAIN` | Optional TURN relay domain | `src/app/api/ice/route.ts` |
| `METERED_API_KEY` | Optional TURN relay key (server only) | `src/app/api/ice/route.ts` |

Rules for new variables:

- `UPPER_SNAKE_CASE`, prefixed by the service: `SUPABASE_*`, `METERED_*`, `<SERVICE>_*`.
- Don't add new `NEXT_PUBLIC_*` variables. If the browser needs a value, return it from a server route (like
  `/api/config` or `/api/ice`) and only if it's safe for every visitor to see. Secrets never leave the server.
- Add every new variable to `.env.example` (with a comment saying what it is and where to get it), to the table in
  `README.md`, and to this table.
- Local values go in `.env.local` (git-ignored). After changing them in Vercel, deploy again: `next.config.ts` reads
  `SUPABASE_URL` at build time for the security headers.

## How to test

1. **Types and build** (both must pass before merging):
   ```bash
   npm run typecheck
   npm run build
   ```
2. **Production-like run with the security headers** (what Vercel serves):
   ```bash
   SECURE_HEADERS=1 npm run build && npx next start -p 3001
   curl -s http://localhost:3001/api/config          # must show the Supabase url and anonKey, not null
   ```
3. **Host + guest in one browser**: open `http://localhost:3001/?fake=1&as=host`, start a room and open it. In a
   second tab open the same room link with `&as=guest` instead of `&as=host`, then Ask to join. The host must see
   "wants to join" with **Admit**; after Admit both show 2 people. There must be no "Test mode: same browser only"
   badge (that badge means the Supabase settings didn't load).
   `?fake=1` gives fake camera, mic and screen; `?as=<name>` gives each tab its own identity.
   Couple rooms (the default theme) need a name typed in the lobby and admit only 2 people; a third gets
   "This room is just for two".
4. **Live site after a deploy** (command line, no browser needed):
   ```bash
   curl -s https://reelroom1.vercel.app/api/config                      # 200 with supabase settings
   curl -sI https://reelroom1.vercel.app/ | grep -io "connect-src[^;]*" # must include the supabase.co address
   ```
5. **Browser checks run on this Mac only.** Before using any browser (the built-in pane or Chrome), confirm the
   machine: `hostname` (paresh-prajapati.local) and its IP
   (`ipconfig getifaddr $(route -n get default | awk '/interface/{print $2}')`), and for a local server that
   `lsof -nP -iTCP:<port> -sTCP:LISTEN` shows a process on this Mac. Never use a cloud or remote browser.
