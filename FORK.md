# Fork Notes (`erkanguven/DSH-better-sidebar`)

This repository is a minimal-patch fork of [`omdsh-dev/DSH-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) (currently based on upstream **`v0.37.0`**) maintained for the [`erkanguven/deepseek-harness-docker`](https://github.com/erkanguven/deepseek-harness-docker) ecosystem.

> Upstream `README.md` / `README_ZH.md` are kept intact so future upstream rebases stay clean. This file summarizes our fork-specific additions and prebuilt distribution.

## Branches & Tags

| Ref / Tag | Purpose | DSH Version |
| :--- | :--- | :--- |
| `main` | Upstream `v0.37.0` + fork patches (source) | `0.4.0-rc.1+` (`Node ^24.22.3 \|\| >=26.13.1`) |
| `prebuilt` | CI-built installable bundle (auto-published from `main`) | `0.4.0-rc.1+` |
| `v0.36.0-prebuilt` | Archived prebuilt bundle for legacy DSH 0.3 | `0.3.x` |

## Install

Install the prebuilt bundle directly from GitHub:

```sh
dsh plugin --profile web add github:erkanguven/DSH-better-sidebar#prebuilt
```

To pin a specific commit or legacy DSH 0.3 release:

```sh
dsh plugin --profile web add github:erkanguven/DSH-better-sidebar#<prebuilt-sha>
# DSH 0.3.x:
dsh plugin --profile web add github:erkanguven/DSH-better-sidebar#v0.36.0-prebuilt
```

## Fork Additions on Top of Upstream `v0.37.0`

1. **Explorer file & recursive folder sizes (`explorerFileSize`):**
   - Optional byte-size column in the file tree (`Settings → Side card → Files` or `explorerFileSize: true` in `cordis.patch.yml`) with bounded server concurrency and in-flight cache invalidation (`fs-tree.ts`).
2. **Editor copy & download actions:**
   - One-click **Copy** (verified clipboard write before showing copied feedback) and **Download** toolbar buttons in the editor; Download delegates to upstream's `downloadOrShareFile` so iOS standalone PWA shares files cleanly without leaving the app.
3. **Terminal floating paste button:**
   - Always-accessible clipboard paste button in writable terminals (`terminal-view.tsx`), enlarged to a `36×36px` touch target on coarse pointers.
4. **Mobile layout refinements:**
   - Safe-area bottom clearance (`+24px`, collapsed to `0` when the on-screen keyboard is open) and hiding the bottom-dock toggle on touch screens.
5. **Automated prebuilt workflow (`.github/workflows/prebuilt.yml`):**
   - Runs typecheck and targeted fork regression tests on Node `24.22.3` and publishes the ready-to-install bundle to the `prebuilt` branch.

## Ecosystem

- **Main Hub:** [`erkanguven/deepseek-harness-docker`](https://github.com/erkanguven/deepseek-harness-docker)
