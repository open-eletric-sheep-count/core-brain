# Local vulnerability data

The feeds are kept here so an audit can run **offline**. They are big and slow to refresh, so
they are data, not source: nothing in this folder is needed to load the skill.

## What lives here

- `nvd/nvdcve-2.0-<year>.json.gz` — the public NVD CVE feeds (National Vulnerability Database,
  NIST), one file per year. Each is a few hundred MB compressed.

## Where they go, and why they are not shipped

Put the files in `nvd/` inside this folder (`global/skills/security-audit/data/nvd/` in the core-brain
repository). They are never committed (`.gitignore`) nor published to npm (`nvd/.npmignore`): each user
downloads them from NIST with the commands below. A machine that already has them reuses them.

## How to update (only when the USER says yes)

```bash
cd <this folder>/nvd
for year in 2024 2025 2026; do
  curl -fL --retry 3 -o "nvdcve-2.0-$year.json.gz" \
    "https://nvd.nist.gov/feeds/json/cve/2.0/nvdcve-2.0-$year.json.gz"
done
```

The download takes minutes and a lot of bandwidth. **Never refresh it on your own**: ask the
USER first. If the data is present, use it offline; if it is missing and there is no network,
record the check as `needs_validation` and name the missing feed.
