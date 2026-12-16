# Keep large map revisions outside Git

The optional release loader handles the December atlas layout with detail levels 6 and 7. An empty or absent `atlas-assets` directory retains the existing build. The site still serves full and miniature WebPs and ordinary XYZ tiles from its own origin. Release storage is only a build input. It is unsuitable for confidential drafts. Keep unpublished continents and review files off the public repository.

## Build locally

Use Python 3.11 or newer and GitHub CLI with read access to releases. Run `python3 scripts/atlas_assets.py restore` before generating the atlas index, testing or building. In CI the three workflows do this before the tile cache key is calculated. The loader skips downloads when all four checksums match.

## Activate an approved release

1. Generate the site-ready WebPs and both registered streams in a separate staging directory. Keep map JSON in Git. From this checkout run `python3 scripts/atlas_assets.py prepare Experimental-December-2026 /path/to/staging`. It copies exactly four binaries into an ignored directory and writes a candidate pin alongside it. It does not publish.
2. After public release approval, attach those four files to a GitHub release in this repository. Use the generated directory name as the tag. Publish the release before enabling the manifest. Never replace files on an existing tag. The tag is derived from the ordered hashes. Keep old releases available for rollback.
3. For the first migration only, add these four paths to the root .gitignore and remove just their index entries with `git rm --cached --` followed by their paths. Existing local copies stay on disk.

```
/maps/Experimental-December-2026.webp
/maps/Experimental-December-2026.mini.webp
/tile-sources/Experimental-December-2026/6.webps
/tile-sources/Experimental-December-2026/7.webps
```

4. Copy the generated JSON pin from `.cache/atlas-assets` to `atlas-assets/`. Update the corresponding maps JSON. Verify the release download in a clean checkout and run `npm run validate:pages`. The loader rejects tracked or unignored managed assets. For a local rehearsal use `restore --local /path/to/four-files` in a disposable copy. The loader replaces those four generated paths after checksum verification.
5. Future updates change only the small pin and any changed metadata. A revert to a previous pin and its corresponding map JSON restores the old version. A cache miss requires access to the pinned release.

This avoids recording new image versions in Git. Previous commits and the size of the deployed site remain unchanged. Do not force-push or purge history as part of activation.
