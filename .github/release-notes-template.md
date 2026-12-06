# Standard release notes

Every GitHub Release uses this format. Do not write notes from scratch.

```bash
./scripts/release-notes.sh vX.Y.Z          # writes .tmp/release-notes-vX.Y.Z.md
$EDITOR .tmp/release-notes-vX.Y.Z.md       # fill in the TODO markers
./scripts/release-notes-lint.sh .tmp/release-notes-vX.Y.Z.md
gh release create vX.Y.Z --title "game-platform X.Y.Z" --notes-file .tmp/release-notes-vX.Y.Z.md --verify-tag
```

The script fills in `What's Changed`, `New Contributors` and `Full Changelog` from the commits
and pull requests since the previous platform tag (`v*`), and leaves the summary and the
highlights for you.

GitHub renders a newline inside a release body as a hard line break. Every paragraph and every
bullet below is therefore a single source line: write the whole paragraph on one line and let the
editor soft-wrap it. The lint script rejects a draft that still has wrapped prose.

## The shape

```markdown
> [!IMPORTANT]
> One paragraph on what this release is and why it matters.
>
> What changes for an existing install: the command to run, defaults that moved, anything the reader must do. Drop this paragraph when there is nothing to say.

## Highlights

* **Area**: What changed, in plain user-facing prose, and what it means for the reader.
* **Area**: Another group of related work.

---

## What's Changed
* <generated>

## New Contributors
* <generated; omitted when nobody new contributed>

**Full Changelog**: <generated>
```

## Rules

1. **Lead with the callout.** Most readers never scroll past it. Say what the release is, name the images (`ghcr.io/cxyfer/game-platform` and `ghcr.io/cxyfer/game-platform-bundled`), and state what breaks or changes for an existing install. Pre-releases say so and name the exact tag to pull.
2. **Write the highlights for operators and game authors, not for the git history.** One bullet per area, a bold area name, then prose: what a person can now do or must now do differently when deploying or building games. Group related commits into one bullet. Never paste commit subjects here.
3. **Explain a changed default with the fix.** Include concrete environment variables, migration notes, or SDK format changes when they affect deployments or game packages.
4. **`What's Changed` is generated.** Only edit it to fix a title that reads badly. It is built from the `(#N)` suffix in commit subjects, because this repository squashes pull requests and GitHub's own generator can drop rewritten commits.
5. **English only.** The release notes are written in English even though repository docs and specs are in Traditional Chinese.
6. **Pre-releases stay pre-releases.** A `-rc.N` tag is published with `--prerelease` and never moves `vX.Y` or `latest`. See [RELEASING.md](../RELEASING.md).
7. **Never hard-wrap prose in the release body.** GitHub turns a newline inside a release body into a hard line break, so a paragraph wrapped at 80 columns reaches the reader broken mid-sentence. Keep each callout paragraph and each highlight bullet on one source line; [`scripts/release-notes-lint.sh`](../scripts/release-notes-lint.sh) fails a draft that is still wrapped.
