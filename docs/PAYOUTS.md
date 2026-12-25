# Driver bank payouts

Automated standard bank payouts stay off until a real admin turns them on at `/admin/payouts`. The operating mode starts at disabled. Pilot mode can pay only the selected driver. Full mode can enroll eligible live drivers and pay them. A test admin cannot change either control. The 15-minute payout job does not move Pickuply's own money. It pays only the available balance in a driver's connected Stripe account, and only earnings that are already transferred, undisputed, and not already in a pending or paid payout. Full mode is not activated by deploying this release.

A transfer into Stripe is not a bank deposit. The earnings screen says that in the timeline.

Full mode reconsiders a `restore_deferred` enrollment after the blocking payout or claim has finished. If the Stripe schedule is already manual, the driver returns to enrolled and the payout job can pay transferred earnings. Recovery does not put that driver back on a daily schedule while automated payouts are on. A restoration failure is saved on the enrollment row and shown on `/admin/payouts`. A deferral that is still open 30 minutes after the payout finished is marked for admin review.

## What stays the same

Capture, cancellation, refunds, disputes, and driver replacement are unchanged. A refund after a transfer still creates a recovery obligation and does not reverse the transfer by itself. An admin can still reverse that transfer from the payouts page. Turning payouts off does not stop transfers or Stripe webhooks.

## Refunds after a bank payout

Pickuply charges the customer on the platform account and then transfers the driver's earnings. A customer refund uses `reverse_transfer: false`, so the transfer stays where it is. If that money has already been paid to the bank, the platform refunds the customer while the driver still has the earnings until a reversal succeeds.

If the reversal runs after the balance is zero, Stripe can leave the connected account negative. These Express accounts were created with Stripe collecting fees and losses. That covers Stripe's loss model for the connected account. It does not mean Stripe reimburses Pickuply for a refund the platform chooses to give. A failed reversal leaves the recovery obligation open. Pickuply's exposure is the refunded customer amount until that recovery succeeds.

The payout job checks for an open dispute again immediately before it calls Stripe. A dispute that arrives during that call can still race a payout. The existing recovery path handles that. Pending payouts are not assumed to be cancelable. Stripe accepts a cancel only for some pending standard payouts, and an automatic or instant payout is not one of them. A rollback must retrieve the payout first. If the cancel call fails, the payout is still in progress.

## Historical payouts

Pariz's $187 payout matches the $102 and $85 earnings exactly once. Darlington's $72.25 matches one earning. The matcher records a payout only in that unique case. Two different combinations that add up to the same amount stay unmatched for an admin. Nothing in this implementation calls that matcher against the live Stripe account.

## Production sequence

Production is the DigitalOcean app `89598ad1-65d8-47cf-8ace-3950e4ba3434`. Vercel is retained only for rollback. Do this only after a separate approval. Do not enable the switch first. Do not apply a migration or deploy until that approval.

1. Confirm the release guard can read the live DigitalOcean deployment and that it matches `scripts/approved-release.json`.
2. Apply the approved migration to the hosted database. For the restore-deferred fix, that file is `0183_restore_deferred_reenroll.sql`. The rollback is `supabase/rollbacks/0183_restore_deferred_skip.sql`.
3. Deploy the matching commit to DigitalOcean. Do not deploy this release to Vercel.
4. Confirm `/admin/payouts` and that no extra payout was created by the migration.
3. On the payouts page, match Pariz's and Darlington's recorded payouts. Confirm the exceptions list is empty or reviewed. Do not guess.
4. Add the hosted schedule. It reads Vault and does not store the secret:

```sql
select cron.schedule(
  'pickuply-payouts',
  '*/15 * * * *',
  $$select net.http_get(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'pickuply_app_url') || '/api/cron/payouts',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'pickuply_cron_secret'))
  )$$
);
```

Confirm the existing transfer job uses the same Vault names before running this. If that job uses `net.http_post`, use that same function here.
5. Turn the switch on for a short trial only after the connected accounts that will be paid are set to a manual payout schedule in Stripe. Leave everyone else on Stripe's daily schedule until their account is switched. New driver accounts need the same manual schedule when their payout account is created, or Stripe can also pay the balance.
6. Watch `/admin/health` and `/admin/payouts`. A run that stops for more than 25 minutes raises an in-app admin alert from the notifications job, which is separate from the payout job. Earnings that stay unpayout for more than 30 minutes raise one alert per driver per hour, and only while the switch is on.

## Emergency stop

Turn the switch off on `/admin/payouts`. That stops new payouts. In-flight payouts that Stripe already accepted keep going. Transfers keep going. To stop the schedule itself:

```sql
select cron.unschedule('pickuply-payouts');
```

Turning the switch off, or setting the mode to disabled, queues restoration for drivers who were enrolled. The recovery job puts back the schedule that was recorded before the account was switched to manual. It waits while a payout or payout attempt is still open. The database watch can see a stale scheduler without calling Stripe. It cannot change a Stripe schedule unless a separate Stripe secret is configured, and that secret is not part of this release. If the app itself is down, schedule restoration waits until the app or that separate secret can run. Retrieve a pending payout before trying to cancel it. A failed cancel means it is still pending. Do not reverse a payout that already reached the bank from this rollback.

## Notifications

The transfer text now says the earnings are in the Stripe account and are not a bank deposit. Bank payout texts use the existing consent, STOP, and driver text preference checks. A historical match does not send one. Each payout event has its own dedupe key.
