# Staying in Sync with Upstream Template Updates

---

"Upstream" just means the original mystic-auth template repo: the one you clicked **Use this template** on. Every so often it gets new fixes or features, and you can pull those into your own project whenever you want. See [Using This Repository as a Template](../overview.md) for everything else about building on top of this template; this page is just the sync mechanism itself.

**Before anything else, the thing most people worry about here: this will not fill your project's history with the template's own commits.** Your `git log` stays exactly what it's always been: your own commits, plus one extra commit for whatever you just pulled in after a sync. Upstream's own commit-by-commit history (all the work that went into building this template) never gets attached to your project at all, no matter how many times you sync over the life of your project. What follows is purely about *file changes* landing in your project, not upstream's history becoming part of it.

If you've never pulled updates from a "template" repo into your own project before, that's fine. It's not a common everyday git workflow. Nothing below requires git knowledge beyond `git add` and `git commit`. Just follow the steps in order.

Prefer to hand this whole process to an AI coding agent (Claude Code, Codex, or similar) instead? See [`agent-prompts/mystic_auth/sync-with-upstream.md`](../../../../agent-prompts/mystic_auth/sync-with-upstream.md) at the repo root for a ready-to-paste prompt.

---

## Before you start

Run the command from the root of the downstream project created from this template. Do not run it from a separate clone of the upstream template. Confirm the following first:

- You know which downstream branch should receive the sync.
- `git status` has been reviewed and any staged work has been committed or stashed.
- You have a recent backup of important local work.
- Docker with the Compose plugin is available if you plan to run the post-sync rebuild and tests. The CI checks also need `jq` (see [CI Local Validation](../../cicd/local-validation.md#host-tools)).

The script requires a clean Git index (`git diff --cached` must be empty). A completely clean working tree is still the recommended starting point. If unstaged or untracked downstream work exists, the script temporarily stashes it, including an app split, applies upstream against a clean tree, and puts the work back at the end (a stash is just a temporary shelf for uncommitted work; nothing on it is lost until you drop it). Ignored files, such as real env files, are not included. If putting the work back conflicts, the sync result stays staged and the saved copy stays on the shelf (`git stash list`) until you resolve it.

The script needs bash 4 or newer (Git Bash, WSL and Linux have it). macOS ships bash 3.2, so run `brew install bash` once; otherwise the script stops at the start with a message saying so.

Before making a preparatory stash, refresh the sync scripts from the latest
fetched upstream branch. The project's own copy of
`scripts/mystic_auth/upstream-sync/` can be stale (an older ownership guard, or
missing some of the `sync-upstream-*.sh` files
the entry point loads), and a stale guard can block a sync the
latest one allows. The script checks this itself and stops with the exact
command if the tools are out of date. Replace the whole folder with
`git restore --source=upstream/<branch> --worktree -- scripts/mystic_auth/upstream-sync/`.
This only changes your working tree; do not commit it. The sync keeps these
files out of its stash and out of its patch (they are already current) and stages
them together with the rest of the result. If they are staged, unstage only the tools folder without discarding its contents.
Never replace it with an older copy recovered from a stash. If the script is
already inside a preserved stash, restore only that exact path, or restore it
from the fetched upstream branch. Leave the rest of the split stash untouched.
Files from an app split that are absent from `HEAD` do not block a first sync
between unrelated histories.

The sync is pull-only. It fetches from the `upstream` remote, applies approved upstream file changes, and leaves the result staged. It does not commit unless you pass `--commit`. It never pushes to `origin`, changes root downstream documentation, or copies secret values into the agent's context.

---

## Record your starting point

Do this once, ideally right after creating your project. A project made with **Use this template** shares no git history with upstream, so until `.mystic-auth-sync-state` exists the first sync cannot tell your edits from upstream's. If you have already customized a seeded file such as `backend/app/core/settings.py` or `frontend/src/app/theme.ts`, that first sync stops with `upstream attempted to change downstream-owned paths`.

Your first commit holds the exact template you started from, so this finds and records it (bash, from the repo root):

```bash
git remote add upstream https://github.com/Nachiket-2024/mystic-auth.git   # skip if it exists
git fetch upstream
tree=$(git rev-parse "$(git rev-list --max-parents=0 HEAD)^{tree}")
base=$(git log upstream/main --format='%H %T' | awk -v t="$tree" '$2==t {print $1; exit}')
echo "${base:?no upstream commit matches your first commit}" > .mystic-auth-sync-state
git add .mystic-auth-sync-state
git commit -m "Record the template baseline"
```

If it reports no match, your first commit differs from every upstream commit (for example, you changed files before committing). Do not guess a commit: a wrong baseline can silently skip upstream fixes.

---

## Step by step

```mermaid
%%{init: {"themeVariables": {"lineColor": "#334155"}} }%%
flowchart TD
    S1["Step 1: review status<br/>(clear index first)"]
    S2["Step 2: run sync-upstream.sh"]
    S3{"Step 3: incoming commits<br/>shown, sync now?"}
    Wait["Nothing changed,<br/>run again later"]
    S4["Step 4: script applies<br/>upstream's changes"]
    Outcome{"Outcome"}
    Silent["Silent partial apply<br/>(rare)"]
    Conflict["Merge conflict"]
    Heads["Broken or branched<br/>migration history (rare)"]
    Clean["Everything applied cleanly"]
    S5["Step 5: result staged,<br/>sync confirmed"]
    S7["Step 7: rebuild and test"]

    S1 --> S2 --> S3
    S3 -- "N" --> Wait
    S3 -- "y" --> S4 --> Outcome
    Outcome -- "1" --> Silent
    Outcome -- "2" --> Conflict
    Outcome -- "3" --> Heads
    Outcome -- "4, none of the above" --> Clean --> S5 --> S7

    classDef decision fill:#eff6ff,stroke:#3b82f6,color:#1e3a8a
    classDef caution fill:#fef9c3,stroke:#ca8a04,color:#713f12
    classDef terminal fill:#dcfce7,stroke:#16a34a,color:#14532d
    class S3,Outcome decision
    class Silent,Conflict,Heads caution
    class S7 terminal
    linkStyle default stroke:#334155,stroke-width:2px
```

Silent partial apply, conflict, and a broken or branched migration history are safety nets, not expected steps. See [Troubleshooting](troubleshooting.md) for each. If upstream removes or moves a file, the script prints an explicit `DELETE`/`MOVE` plan before asking for confirmation. Intentional upstream-owned deletions and renames are applied directly from the fetched tree, even if the old path is already absent from the downstream index.

For an upstream-owned file that still exists in the recorded upstream baseline but is missing from the downstream `HEAD`, the script restores that baseline file to the index before applying the three-way patch. This gives Git the base it needs for a later upstream edit. True upstream deletions and renames skip that step and use the explicit structural operation instead.

The ownership guard runs before any patch is applied. It blocks the entire sync if upstream changes downstream-owned product code, tests, CI, or app folders. It protects `backend/app/`, `frontend/src/app/`, every `tests/**/app/` tree, `ci/app/`, and the `app/` folders under `docs/`, `screenshots/`, `scripts/`, `agent-prompts/`, `local-scripts/`, `docker/`, `env/`, and `makefiles/`, except for the documented shared SDK and entry point files. It also lets upstream edits through for the seeded files `app_sdk.*`, `backend/app/models.py`, `frontend/src/app/main.tsx`, `frontend/src/app/theme.ts`, the `README.md` in each `app/` folder, the `env/app/.env*.example` files, the starter `frontend/src/app/legal/` and `status_pages/` components, and `scripts/app/env-tools/*.example` once they exist in the recorded baseline; these merge three-way, so a customized copy conflicts instead of being overwritten. `backend/app/models.py` newly seeded upstream is added if the project has none, or left alone (reported) if the project already has its own. Four named template reference tests (`test_app_extension_points_unit.py`, `app_import_boundary.test.ts`, `app_route_table.test.tsx`, `legal_policy_parity.test.ts`) can be added once when the project has no file at that path; any other new path under `tests/**/app/` stays blocked. Older template reference tests may be grandfathered when the same path exists in the recorded upstream baseline; newly added downstream tests remain blocked. The three initial `ci/app/` entrypoints have a one-time bootstrap allowance for projects created before the CI split; after they exist in the consumer baseline, upstream edits remain blocked. On a first sync between unrelated histories, downstream-only paths, including app files temporarily absent because the app split was stashed, are not treated as incoming changes or ownership violations.

If a downstream checkout has the pre-grandfathering sync script, preserve the
pending work, verify the inherited test path existed at the last sync, replace
only the upstream-owned sync files (the entry point and its sibling files)
with the fetched upstream versions, and rerun.
Do not force the sync, skip the ownership check, or weaken it for new tests.

Root `README.md`, `SECURITY.md`, and `CONTRIBUTING.md` are downstream-owned starting points too. If upstream changed them, the script reports and excludes those changes so the local copies are preserved while unrelated upstream fixes continue. Most syncs follow the “Clean” path.

---

### Step 1: Check that you don't have unsaved work

```bash
git status
```

If this lists any files, save your work first when practical: either commit it normally, or run `git stash` to set it aside. The sync specifically refuses a dirty index (`git diff --cached`), even if the staged changes are unrelated, because the index is the sync's merge/apply workspace and commit boundary. Unstaged and untracked work can be preserved automatically, but starting clean makes the resulting sync commit and any recovery straightforward.

---

### Step 2: Run the sync script

Do this from the main folder of your project (the repo you created from **Use this template**).

```bash
./scripts/mystic_auth/upstream-sync/sync-upstream.sh        # Git Bash / WSL / Linux / macOS
# .\scripts\mystic_auth\upstream-sync\sync-upstream.ps1      # PowerShell
# scripts\mystic_auth\upstream-sync\sync-upstream.cmd        # Command Prompt
```

The entry point loads small bash files stored beside it: abort, ownership guard, review, apply, and finalize. Keep the whole folder together when copying or updating the sync tool. The `.ps1`/`.cmd` entry points locate the Git Bash that ships with Git for Windows and run the bash entry point, so PowerShell/Command Prompt users still have one command.

The very first time you run this, it also quietly sets up a second connection to the original template repo (git calls this a "remote", and this one's named `upstream`). That's just so the script knows where to download updates from. It does not touch your existing GitHub connection (`origin`) and does not push or upload anything anywhere. It only downloads.

---

### Step 3: Read what it found, and say yes or no

You'll see something like this printed:

```
Incoming commits from upstream/main:
a1b2c3d Add rate limiting to login
9f8e7d6 Fix OAuth redirect edge case

Sync these into the current branch now? [y/N]
```

That's the list of what's new upstream since you last synced (or ever, if this is your first time). Type `y` and press Enter if you want to bring those changes in. Type `N` (or just press Enter) if you'd rather wait: nothing will be changed, and you can run the script again later whenever you're ready.

---

### Step 4: The script copies upstream's changes into your files

This step is fully automatic: you don't type or decide anything here. For almost every file, this just quietly works: your code and upstream's code are kept in separate files and folders by design. See the [ownership split](../ownership-split.md) for the table. When it's done, one of four things will have happened, checked automatically in this order:

1. **Something silently failed to apply** (rare): go to [If it reports a silent partial apply](troubleshooting.md#if-it-reports-a-silent-partial-apply).
2. **It hit what's called a "conflict"**: go to [Step 6](troubleshooting.md#step-6-conflict-resolve-it).
3. **It left the migration history broken or branched** (rare): two heads means this app and upstream both added a migration, so go to [If it reports multiple alembic heads](troubleshooting.md#if-it-reports-multiple-alembic-heads). A missing parent revision means upstream removed migrations yours pointed at, so go to [If Alembic cannot find a revision](troubleshooting.md#if-alembic-cannot-find-a-revision).
4. **None of the above (everything applied cleanly)**: go to **Step 5**.

Most syncs hit none of 1-3 and go straight to Step 5. The two "rare" cases are safety nets, not expected steps; they exist so a bad sync fails loudly instead of quietly.

The script applies tracked file changes; it does not migrate database data or
convert Docker volumes. Before starting a synced Compose stack, review any
database major-version change in the incoming diff and follow the matching
upgrade procedure. For a new PostgreSQL major, use the
[dump-and-restore data-volume upgrade](../../deployment/database-migrations.md#postgresql-major-version-data-volume-upgrade)
before starting the new PostgreSQL major against existing deployment data.

---

### Step 5: Clean sync: you're basically done

You'll see a message saying the sync succeeded and that **nothing was committed**: the upstream changes and `.mystic-auth-sync-state` are staged for you to review. Look at them with `git diff --cached --stat`, run the checks, and commit when you are happy. (Pass `--commit` to the script if you prefer it to create the commit for you.) There's no Step 6 here; that number belongs to the conflict-resolution path in [Troubleshooting](troubleshooting.md#step-6-conflict-resolve-it), which a clean sync skips entirely. Continue to [Step 7: Rebuild and test](rebuild-and-push.md#step-7-rebuild-and-test-before-you-trust-any-of-it).

If you decide you do not want the sync after all, abandon it instead of committing:

```bash
scripts/mystic_auth/upstream-sync/sync-upstream.sh --abort
```

`--abort` first explains, in plain words, exactly what it will undo (which files go back to your last commit, which new files get deleted), what it leaves alone (your history, files the sync did not change, ignored files such as real env files, the sync tools), and what you lose (the sync's partial result and any edits you made on top of it in those files). It then waits for you to type `abandon`; anything else cancels.

Uncommitted work that you had before the sync comes back as it was then, even after a clean sync. The sync records it in the local ref `refs/mystic-auth/sync-saved-work`, so `--abort` never picks a stash by its name or touches an older one. It never touches your own staged work when no sync is pending. Do not use `git reset --hard`.

If a sync stops on a conflict or a migration history error, do not start another
sync. Either resolve the existing staged changes, verify the migration graph, and
commit that pending sync result first, or abandon it with `--abort` (see above). The state file is already staged by the
script and must remain aligned with the reviewed sync.

The same rule applies to a clean sync you have not committed yet. If
`.mystic-auth-sync-state` is staged but not committed, commit it (or abandon it with `--abort`) before syncing again. Do not stash
the staged result or let the next run fall back to a fresh first sync. The script refuses to start another sync on top of an unfinished one and tells you so.

---

## Pages

- [Rebuild, Push, and Reference](rebuild-and-push.md): rebuilding and testing, pushing, how the sync stays fast across many syncs, and a worked conflict-resolution example.
- [Troubleshooting](troubleshooting.md): a silent partial apply, a merge conflict, or a migration history error.
- [Syncing with an AI Coding Agent](agent-prompt.md): a copy-paste starting prompt for handing this whole process to an agentic coding tool instead of following the steps above by hand.

---
