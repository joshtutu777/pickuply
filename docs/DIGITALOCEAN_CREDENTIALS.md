# DigitalOcean release credentials

Production is DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434`. Keep two different API tokens.

| Name | Purpose | Where the working value lives |
| --- | --- | --- |
| `DIGITALOCEAN_ACCESS_TOKEN` | Read-only release guard. Reads the live app, deployment, and source commit. It cannot create a deployment. | Shared gitignored `.env.local` on the main checkout |
| `DIGITALOCEAN_DEPLOY_TOKEN` | Creates an App Platform deployment after the owner confirms the commit and the current production deployment. | Same shared gitignored `.env.local` |

Do not put either value in git, chat, screenshots, or command output. `.env.local` is gitignored. Worktrees read the main checkout file through the shared Git directory, so the tokens do not need to be copied into each worktree. An optional machine store is `%USERPROFILE%\.pickuply\digitalocean.env`. That file is outside the repository.

## Minimum deploy scopes

Creating a deployment is `POST /v2/apps/{app_id}/deployments`. DigitalOcean requires `app:update` for that call. Custom scopes must also include the scopes DigitalOcean requires with `app:update`:

- `app:read`
- `app:update`
- `regions:read`
- `sizes:read`
- `actions:read`

Leave Full Access, `app:create`, `app:delete`, and `app:access_console` off.

The read-only guard token keeps its existing read scopes. Do not replace it with the deploy token.

## Permission preflight

Before a hosted migration or any production change, run:

```
node scripts/digitalocean-credentials.mjs
```

That command checks that both tokens are present and different, that the read token can read the app and cannot create a deployment, and that the deploy token can read the app. Deploy permission is verified with `POST /v2/apps/00000000-0000-4000-8000-000000000000/deployments`. That app id is not the production app, so the check cannot start a production deployment. A 404 means the token is allowed to deploy. A 403 means it is not. If permission cannot be verified, stop. Do not apply a hosted migration and do not deploy.

The same check runs at the start of `node scripts/release-deploy.mjs`.

## Deploy

Automatic DigitalOcean deploys stay off. `deploy_on_push` must remain false.

A production deploy still needs the owner's confirmation of the commit and the current production deployment:

```
node scripts/release-deploy.mjs --confirm-sha <40-character-commit> --confirm-deployment <current-deployment-id>
```

The command uses `DIGITALOCEAN_DEPLOY_TOKEN`. It does not use the read-only guard token to deploy. It does not apply migrations, roll back, or edit `scripts/approved-release.json`.

## Expiration and rotation

Create both tokens with a 90-day expiration unless a shorter window is required. Record the creation date in the password manager, not in git.

Rotate a token when it is 14 days from expiry, after any suspected exposure, or when a permission check returns 401.

1. Create the replacement token in DigitalOcean with the same name pattern and the scopes for that token.
2. Put the new value only in the shared gitignored `.env.local`, or in `%USERPROFILE%\.pickuply\digitalocean.env`.
3. Run `node scripts/digitalocean-credentials.mjs`.
4. Revoke the old token in DigitalOcean.
5. Run the credential preflight again.

Do not rotate by pasting a token into chat. Do not generate a new deploy token for each release. Reuse the current deploy token until rotation is due.
