# Upgrade an adapted Cradle checkout

Keep a Git commit that records your business's intended behavior and the Cradle
revision it started from. Keep local answers, deployment credentials, and
customer data outside Git. Treat the code upgrade and the data migration as
separate checkpoints.

## Choose a release and back up

1. Fetch the Cradle remote and its tags. Read the target release's
   `RELEASE.json` and any intervening releases. Check the supported archive
   version, changed contracts, and migration instructions before selecting the
   release. This example assumes `upstream` is Cradle's repository. Use
   `origin` if that is already your Cradle remote.

   ```sh
   git fetch upstream --tags
   git show v0.6.0:RELEASE.json
   git log --oneline HEAD..v0.6.0
   ```

2. Record your current commit and keep that revision runnable. Stop local dev
   and preview before a CLI backup. For a hosted workspace, coordinate a pause in
   writes and take the verified Settings download. Keep the archive and the
   matching source, private configuration and deployment receipts separately.
   Restore into a disposable checkout and read back representative data before
   you rely on the archive. See [Installation archives](installation-archives.md).

3. List the company checks to repeat in staging. Include an existing business
   record, a field default on a new record, a search and an export, and at least
   one allowed and one refused action for each affected role.

## Integrate and test in a separate checkout

Start with a clean working tree. Use a new worktree so the merge and rehearsal
have their own local configuration and storage. Restore the pre-upgrade backup
with the old source in that worktree before merging. Keep its app stopped
during the merge and migration.

```sh
git worktree add -b upgrade/v0.6.0 ../cradle-upgrade HEAD
cd ../cradle-upgrade
git merge --no-ff --no-commit 'v0.6.0^{commit}'
git status --short
git diff --name-only --diff-filter=U
```

- Company-only paths such as `examples/<company>/` merge when the release has
  no changes there. A native base's schema, records and access live in the
  installation database. Bring them to the rehearsal with an archive.
- Where both sides changed a renderer, policy, installer, or schema input,
  inspect both versions and retain the company's intent and the release's new
  behavior. `git show :2:path/to/file` shows the company side and
  `git show :3:path/to/file` shows the release side during the merge.
- Keep the bytes and filenames of already-applied migrations on both sides.
  Compare overlapping IDs and resolve any collision before applying updates.
  Put the resolution for an already-applied migration in a new migration.
- If `sources.lock.json` conflicts, resolve and stage the source first. Take a
  side as a temporary lock, stage it, then regenerate it against the resolved
  tree. If contract sources changed, regenerate their derived views before
  locking. Inspect the resulting diff.

```sh
# If CONTRACT.md changed, run: node src/base/contract-docs.mjs write
# Stage your resolved source files and any regenerated views first.
node scripts/edition-authoring/cli.mjs lock
git add sources.lock.json
node scripts/edition-authoring/cli.mjs check
git diff --cached --check
```

The original archive stays paired with its original source. If archive formats
changed, the release may refuse a direct import. Export again once the upgrade
and readback succeed.

Use the target checkout's pinned tools. With dev and preview stopped, install
the target's locked dependencies and migrate the rehearsal's local state.

```sh
pnpm install --frozen-lockfile
pnpm run db:migrate:local
pnpm run test:contract
```

Run the tests for the source you resolved and exercise your company checks
through the local app. An archive restore suspends non-owner access. Verify
the refusal, readmit the test collaborator and check their authority. To
rehearse an in-place upgrade with active memberships, first grant those roles
on the old revision in a disposable installation. Then migrate that same
installation and check the existing grants without assigning them again.
See [Verification](verification.md) for the full suite and its runtime.

Commit the tested merge before using it for an installation update. If the
candidate fails before updating the live database, keep running the original
release. After migrations, switching source commits alone cannot undo database
changes. Rehearse restoration of the pre-upgrade archive with the old source
before choosing a rollback plan. A local archive restore does not directly
restore hosted resources. See [hosting updates](installation.md#update-or-remove)
for applying a successful candidate to the same hosted environment.
