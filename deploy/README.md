# Deploying without your own computer

The website and the sync server are one Cloudflare Worker, `kitestring`. They go live together, from GitHub:
**Actions > [Deploy site and sync server](../../../actions/workflows/deploy.yml) > Run workflow**, on `main`.

| Action | What it does |
| --- | --- |
| `check` | Reads the live settings and does a dry run. Changes nothing. |
| `deploy` | Puts `main` live if its `check` and `browser` tests passed, then tests the live site. Goes back to the previous version if that fails. |
| `rollback` | Puts back the version id you give it. Each deploy prints the one it replaced. |

`scripts/deploy-site.mjs` does the work. It reads the database id and the Access settings from the live Worker,
so `deploy/wrangler.local.jsonc` is not needed. It stops if a deploy would remove a live setting. `ALLOWED_EMAILS`
is a secret stored on the Worker, and deploys keep it.

A deploy never changes the database. The run lists any migration that still has to be applied; see
[worker/AUTH.md](../worker/AUTH.md).

## Set up once, or again after losing the token

1. In Cloudflare, [create an API token](https://dash.cloudflare.com/profile/api-tokens) from the
   **Edit Cloudflare Workers** template. Add the permission **Account > D1 > Edit**. Limit it to the one account.
2. In this repository, add it as an [Actions secret](../../../settings/secrets/actions) named `CLOUDFLARE_API_TOKEN`.
   If the token can see more than one account, also add `CLOUDFLARE_ACCOUNT_ID`.
3. Run the workflow with `check`.

## The Mac app

GitHub builds it too: **Actions > [Mac app (DMG)](../../../actions/workflows/mac-release.yml) > Run workflow**. With a
tag it also makes a draft release to publish. Releases are signed ad hoc, so no signing key has to be kept.
GitHub's Mac machines are sometimes all busy; a cancelled run can be started again. Trying the app still needs a Mac.
