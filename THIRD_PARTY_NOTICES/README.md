# Third-party notices

This directory lists the application dependency licenses: one file per
package under `backend/` (Python, 72 packages) or `frontend/` (npm, 130
packages: the 126 production packages plus the optional peer packages
`typescript`, `csstype`, `@types/react` and `@types/react-dom`). Each file has the package's name, version, license
identifier, copyright line, and full license text. Any package `NOTICE` file
is included with that package's license.

The backend runtime image copies its notices to
`/usr/share/licenses/mystic-auth/backend/`. The production frontend serves its
notices at `/third-party-notices/`. This keeps the notices available with the
application artifacts instead of leaving them only in the source checkout.

This inventory covers Python and npm application dependencies. The
`db_backup` image adds its own notices under
`/usr/share/licenses/mystic-auth/db-backup/`:

- `rclone/` holds rclone's source and Go module license files, collected from
  the exact source used to build the binary.
- `wolfi/packages.tsv` lists every installed Wolfi package with its version and
  license identifier. It is generated during the image build, so no copy is
  kept in this repository. It lists license identifiers, not license texts.

CI checks that both are present and that every package row names a license. The
image SBOM remains the package-level record. This is not a legal determination
of license obligations.

Split as one file per package (not one combined file) so a dependency
bump's diff touches only the packages that actually changed, not a single
multi-thousand-line file shifting around on every regeneration.

## Regenerating

Backend (run from an isolated venv built from `backend/requirements.txt`,
not the host environment - the installed set differs):

```bash
pip install pip-licenses
pip-licenses --format=json --with-license-file --no-license-path --with-urls
```

Frontend (production dependencies only):

```bash
cd frontend
npx license-checker-rseidelsohn --production --excludePackages "frontend@0.0.0" --json
```

Write one `backend/<name>-<version>.txt` or `frontend/<name>_<version>.txt`
file per entry (for a scoped npm package, `@` and `/` become `_`, so
`@tanstack/react-query` 5.108.2 is `_tanstack_react-query_5.108.2.txt`). Include the package name, version, license identifier, source URL,
copyright line, full license text, and any package `NOTICE` file. The npm
inventory command reports metadata; copy the actual license and notice files
from each matching package in `frontend/node_modules/`, rather than treating
the license identifier as a substitute for its text. If an npm package omits
its license file, retrieve it from the matching source release and record the
source used. Review the changed inventory against the production dependency
list before distributing an image. `ci/mystic_auth/tooling.sh third-party-notices`
fails when a file no longer matches `backend/requirements.txt` or
`frontend/package-lock.json`.
