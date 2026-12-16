---
name: git-branching
description: Branching and release rules for this repo (develop → prod flow). Use this skill before creating a branch, committing, merging, opening a pull request, pushing, or releasing in this repository, even if the user doesn't mention branches — for example "add a feature", "fix this bug", "commit this", "open a PR", "merge it", "ship it", "release", or "deploy to production".
---

# Git branching rules for ReelRoom

This repo has two long-lived branches:

| Branch | Purpose | Vercel |
| --- | --- | --- |
| `develop` | Integration branch. All finished features land here first. | Preview deployments |
| `prod` | Released code only. What your friends use. | Production deployment |

## Rules

1. **Never commit directly to `develop` or `prod`.** All work happens on a short-lived branch.
2. **Every new branch is cut from the latest `develop`:**
   ```bash
   git switch develop
   git pull origin develop
   git switch -c feature/<short-name>
   ```
   Prefixes: `feature/` for new features, `fix/` for bug fixes, `chore/` for tooling, docs and config.
   Use short kebab-case names, for example `feature/android-screen-share`, `fix/ios-audio`.
3. **When the work is done, merge it into `develop`:**
   - Preferred: push the branch and open a pull request with base `develop`.
   - Locally: `git switch develop && git merge --no-ff feature/<short-name>`.
   - Then delete the branch: `git branch -d feature/<short-name>` (and on GitHub, if it was pushed).
4. **Releases go `develop` → `prod`, and only when the user asks for a release.**
   - Preferred: open a pull request with base `prod` and head `develop`.
   - Locally: `git switch prod && git pull origin prod && git merge --no-ff develop`.
   - Optionally tag it: `git tag -a vX.Y.Z -m "Release vX.Y.Z"`.
   - Never merge a feature branch straight into `prod`, and never merge `prod` work that isn't in `develop`.
5. **Never force-push, rebase or reset `develop` or `prod`.** Rewriting is only allowed on your own
   unpushed feature branch.
6. **Before merging, the app must build:** run `npm run build` on the branch and fix any errors first.
7. If a change seems to need a different flow (for example an urgent fix that must skip `develop`),
   stop and ask the user instead of improvising.

## Checklist for Claude

- Before editing code, check the current branch (`git branch --show-current`). If it's `develop` or
  `prod`, create a branch from `develop` first.
- Commit and push only when the user asks; merging into `develop` or releasing to `prod` also needs
  the user's go-ahead.
- After a release, switch back to `develop` so new work doesn't start from `prod`.
