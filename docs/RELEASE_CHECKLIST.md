# Release checklist

Production is DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434`. Vercel is retained only for rollback.

1. Run `npm run preflight`. Stop if it refuses the checkout.
2. Run `node scripts/digitalocean-credentials.mjs`. It checks the read-only guard token and the separate deploy token. Deploy permission is probed against a nonexistent app id, so this check cannot start a production deployment. If either credential or the deploy permission cannot be verified, stop before a hosted migration or any production change.
3. Run `node scripts/release-guard.mjs`. It must read the live DigitalOcean deployment, confirm the source commit, and match `scripts/approved-release.json`. A missing DigitalOcean token, an inactive deployment, or a commit mismatch refuses the release.
4. Run the release tests, typecheck, and production build.
5. Apply an approved migration only after the owner says so, and only after the credential preflight passed. The release guard does not apply migrations.
6. Deploy the approved commit to DigitalOcean only after the owner confirms the commit and the current production deployment. Use `node scripts/release-deploy.mjs --confirm-sha <commit> --confirm-deployment <deployment-id>`. That command uses `DIGITALOCEAN_DEPLOY_TOKEN`. Do not deploy that release to Vercel. Keep automatic DigitalOcean deployments disabled.
7. After the deployment is verified, update only `scripts/approved-release.json` with the DigitalOcean deployment id and source commit.
8. If the release must be undone, use the approved rollback. Keep Vercel available until the owner retires it.

Credential setup, expiration, and rotation are in `docs/DIGITALOCEAN_CREDENTIALS.md`.

Before real customers: upgrade Supabase to Pro for daily backups.
