# Syncing Upstream: Rebuild, Push, and Reference

---

```mermaid
%%{init: {"themeVariables": {"lineColor": "#334155"}} }%%
flowchart TD
    Sync["Staged sync result<br/>(or resolved conflicts)"]
    DB{"Database major version<br/>changed in the diff?"}
    Up["Follow the data-volume<br/>upgrade first"]
    Build["Step 7: compose up --build,<br/>backend tests, frontend typecheck + build"]
    Ok{"All green?"}
    Fix["Fix the break<br/>(for example a renamed dependency)"]
    Push["Step 8: commit, then push or open<br/>your own pull request"]

    Sync --> DB
    DB -- "yes" --> Up --> Build
    DB -- "no" --> Build
    Build --> Ok
    Ok -- "no" --> Fix --> Build
    Ok -- "yes" --> Push

    class DB,Ok decision
    class Fix caution
    class Push terminal
    classDef decision fill:#eff6ff,stroke:#3b82f6,color:#1e3a8a
    classDef caution fill:#fef9c3,stroke:#ca8a04,color:#713f12
    classDef terminal fill:#dcfce7,stroke:#16a34a,color:#14532d
    linkStyle default stroke:#334155,stroke-width:2px
```

---

## Step 7: Rebuild and test before you trust any of it

Even a sync that applied with zero conflicts can quietly change how the app behaves, so don't skip this:

Before starting the stack, review database image major-version changes in
the synced Compose files. The sync script only applies files; it does not
upgrade a data volume. If the database major version changed, follow its
documented migration procedure first. For a new PostgreSQL major, use the
[encrypted dump-and-restore upgrade](../../deployment/database-migrations.md#postgresql-major-version-data-volume-upgrade)
and keep the old project and volume available until acceptance is complete.

A sync can also raise the Python or Node version. The containers pick it up on rebuild, but your own code must work on it, and anything you run directly on your machine needs the versions that `.github/workflows/ci.yml` pins.

```bash
BACKEND_BUILD_TARGET=test docker compose -f docker/mystic_auth/compose/docker-compose.dev.yml -f docker/app/compose/docker-compose.dev.yml --env-file env/mystic_auth/.env.dev --env-file env/app/.env.dev up -d --build
scripts/mystic_auth/docker/dev/backend-exec.sh sh -c 'export DATABASE_URL=$(sed -n s/^DATABASE_URL=//p env/mystic_auth/.env.dev); python -m pytest tests/backend/'
```

`BACKEND_BUILD_TARGET=test` adds pytest to the backend image. For PowerShell and for returning to the normal image, see [Running pytest in the backend container](../../docker/dev-workflow.md#running-pytest-in-the-backend-container).

`scripts/mystic_auth/docker/dev/backend-exec.sh` wraps `docker compose exec --user root -w /repo backend` with the two workarounds it needs to actually work everywhere: `--user root` (native Linux only, or pytest-cov's coverage output crashes with a permission error) and `MSYS_NO_PATHCONV=1` (Windows Git Bash only, or this fails with `Cwd must be an absolute path`). Both are no-ops on platforms that don't need them, so the one wrapped command is safe to run as-is regardless of what you're on. See [Docker Overview: running a one-off command inside a container](../../docker/dev-workflow.md#running-a-one-off-command-inside-a-container) for the full explanation of both, if you ever need to run something the wrapper doesn't cover.

**A dependency rename is the sharpest example of why this step matters.** If `frontend/package.json` swaps out a dependency (e.g. `react-router-dom` was retired upstream in favor of `react-router` v8, since the old package stopped receiving security patches), the sync applies that swap to `package.json` and to every import inside `frontend/src/mystic_auth/`, since that's what upstream's own diff touches. It does **not** touch `frontend/src/app/`, your own code, even if it imports the exact same old package. Git sees no conflict there at all: `package.json` merges cleanly, so there's no marker to prompt you. The breakage only shows up as `npm run typecheck`/`npm run build` failing on a now-missing package once you run it, which is exactly what this step is for.

---

## Step 8: Commit and push whenever you're happy with it

The sync never commits by itself: its result is staged, waiting for you. Once the checks in Step 7 are green, commit it with the message the script printed (`git commit -m "Sync upstream template updates (mystic-auth@<sha>)"`). That gives you one new, ordinary commit on top of your project's history. If you would rather throw the sync away, `sync-upstream.sh --abort` explains what it will undo and asks before doing anything. Push the commit to your branch, or open your own internal pull request to have a teammate look it over first. There's no PR or step required back against the original template repo; the sync only ever pulls, it never pushes anywhere.

---

## How it stays fast and accurate even after 20+ syncs

Behind the scenes, the script keeps a small tracked file, `.mystic-auth-sync-state`, containing the exact upstream commit you last synced to. It updates that file automatically every time you sync and stages it with the rest of the result, so it lands in the same commit. Each new sync uses that file to look at only what changed upstream *since then*, rather than re-checking your entire codebase from scratch every time. That's what keeps the "what's new" list accurate and keeps unrelated files from ever being flagged, no matter how many releases you've already pulled in. You never read or edit this file yourself; just don't delete it. If it ever goes missing, the next sync behaves like a first sync, which stops if you have customized seeded files. Restore the file from your git history before syncing.

`scripts/mystic_auth/upstream-sync/sync-upstream.sh` and the `sync-upstream-*.sh` files beside it (abort, record, ownership, review, apply and finalize) are upstream-owned, same rule as [the rest of `mystic_auth/`](../ownership-split.md): don't hand-edit them in a downstream project. Keep them all together. If you're contributing a change to the sync mechanism, `tests/scripts/mystic_auth/upstream-sync/test-sync-upstream.sh` regression-tests it end-to-end against throwaway fake repos, without touching this repo's own history. Run it after changing any of them.

`sync-upstream.ps1`/`sync-upstream.cmd` are thin platform entry points, not a second implementation: they locate Git Bash and run the real `sync-upstream.sh` through it, so there's no separate logic for `test-sync-upstream.sh` to cover and nothing to keep in sync by hand. They only need touching if the real script's invocation contract changes (its arguments, or what it expects on stdin for the `y/N` prompt).

That test suite also asserts every `scripts/**/*.sh` is tracked as mode `755` in this repo's own git index. This repo runs with `core.filemode=false` (common on Windows), so a plain local `chmod +x` never shows up as a diff. If you add a script and forget to make it executable, fix it with `git update-index --chmod=+x path/to/script.sh` instead.

**As a downstream user, you don't need to do anything about this.** A script under `scripts/**/*.sh` can occasionally land non-executable after a sync, for the same `core.filemode=false` reason. `sync-upstream.sh` checks for this and restores it automatically before deciding whether to commit; you'd only notice from a line in the sync output (`Restoring the executable bit on files that lost it during this sync:`), never from a script failing to run.

---

## Resolving a conflict in `main.py` / `App.tsx`

Before running the sync, it's worth keeping a throwaway copy of any shared file you've edited recently (`cp backend/app/main.py /tmp/main.py.bak`, or just note the output of `git diff HEAD~<n> -- backend/app/main.py` if you know when you last edited it). This is cheap insurance so you have something to compare against if a merge does something unexpected. `git stash` works too, if you'd rather not touch anything until after the merge.

Most of the time this isn't even a real conflict: if your router registration is on its own line and upstream's change landed elsewhere in the file, git applies both changes automatically and you won't see a conflict marker at all. A real conflict only happens when both sides touch the exact same lines, e.g. you both added a new router registration right after the same existing one:

```python
app.include_router(health_router)
<<<<<<< HEAD
app.include_router(projects_router)          # yours
=======
app.include_router(some_new_upstream_router)  # upstream's
>>>>>>> upstream/main
```

Resolve it like any git conflict: decide what the merged result should be, almost always **both** lines, delete the `<<<<<<<`/`=======`/`>>>>>>>` markers, then continue. Neither sync path (squash merge or incremental apply) leaves an in-progress merge state, so "continue" just means staging and committing yourself. There is no `git merge --continue` or `git apply --continue` to run:

```python
app.include_router(health_router)
app.include_router(some_new_upstream_router)
app.include_router(projects_router)          # yours
```

```bash
git add backend/app/main.py
git commit -m "Sync upstream template updates (mystic-auth@<sha>)"
```

Same process for `App.tsx`'s route list. Once the conflicts are resolved and staged, rebuild and re-run the test suite before trusting it: see [Testing Overview](../../testing/overview.md).

---

See [Syncing Upstream](README.md) for the earlier steps, or [Troubleshooting](troubleshooting.md) for a conflict, a silent partial apply, or multiple alembic heads.

---
