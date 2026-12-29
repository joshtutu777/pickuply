-- Read-only counts for release monitoring. Works before and after migrations 0185-0189.
-- Take one sample before the migrations, then one every five minutes.

begin transaction read only;

select 'sampled_at', now()::text
union all select 'schema', max(version) from supabase_migrations.schema_migrations
union all select 'jobs', count(*)::text from public.jobs
union all select 'jobs_last_30m', count(*)::text from public.jobs where created_at > now() - interval '30 minutes'
union all select 'offers_last_30m', count(*)::text from public.job_offers where created_at > now() - interval '30 minutes'
union all select 'job_events_last_30m', count(*)::text from public.job_events where created_at > now() - interval '30 minutes'
union all select 'notifications_last_30m', count(*)::text from public.notifications where created_at > now() - interval '30 minutes'
union all select 'drivers', count(*)::text from public.drivers
union all select 'drivers_online', count(*)::text from public.drivers where is_online
union all select 'payment_' || payment_status, count(*)::text from public.jobs where payment_status is not null group by payment_status
union all select 'overdue_payments', count(*)::text from public.jobs
  where payment_status = 'awaiting_payment' and payment_due_at < now() - interval '10 minutes'
union all select 'transfers', count(*)::text from public.ledger_entries where stripe_transfer_id is not null
union all select 'paid_payouts', count(*)::text from public.driver_bank_payouts where status = 'paid'
union all select 'open_payout_claims', count(*)::text from public.stripe_payout_claims where state in ('open', 'sending', 'ambiguous')
union all select 'sms_' || status || '_last_30m', count(*)::text from public.transactional_sms
  where created_at > now() - interval '30 minutes' group by status
union all select 'stripe_events_last_30m', count(*)::text from public.stripe_events where received_at > now() - interval '30 minutes'
union all select 'cron_' || job_name,
  case when ok then 'ok ' else 'FAILED ' end || round(extract(epoch from now() - finished_at) / 60)::text || 'm ago'
  from public.cron_job_runs;

rollback;
