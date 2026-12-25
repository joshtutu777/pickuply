# Release checklist

Production is DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434`. Vercel is retained only for rollback.

1. Run `npm run preflight`. Stop if it refuses the checkout.
2. Run `node scripts/release-guard.mjs`. It must read the live DigitalOcean deployment, confirm the source commit, and match `scripts/approved-release.json`. A missing DigitalOcean token, an inactive deployment, or a commit mismatch refuses the release.
3. Run the release tests, typecheck, and production build.
4. Apply an approved migration only after the owner says so. The release guard does not apply migrations.
5. Deploy the approved commit to DigitalOcean only after the owner says so. Do not deploy that release to Vercel.
6. After the deployment is verified, update only `scripts/approved-release.json` with the DigitalOcean deployment id and source commit.
7. If the release must be undone, use the approved rollback. Keep Vercel available until the owner retires it.

Before real customers: upgrade Supabase to Pro for daily backups.
