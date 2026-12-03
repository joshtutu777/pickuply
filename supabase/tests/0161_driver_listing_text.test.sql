-- Local Supabase only. Do not run this against the hosted project.

begin;

select plan(8);

select is(
  public.redact_listing_text('Bonus sofa 4-seater with small  ottoman'),
  'Bonus sofa 4-seater with small ottoman',
  'the sofa description stays readable'
);

select is(
  public.redact_listing_text('Sofa from Marietta, 30008 to College Park, 30349'),
  'Sofa from Marietta, 30008 to College Park, 30349',
  'cities and ZIP codes stay in the description'
);

select ok(
  public.redact_listing_text('Call 404-555-0199 or pat@example.com from 100 Market Street, apt 4, gate code 1234')
    not like '%404%'
    and public.redact_listing_text('Call 404-555-0199 or pat@example.com from 100 Market Street, apt 4, gate code 1234')
      not like '%@%'
    and public.redact_listing_text('Call 404-555-0199 or pat@example.com from 100 Market Street, apt 4, gate code 1234')
      not like '%Market%'
    and public.redact_listing_text('Call 404-555-0199 or pat@example.com from 100 Market Street, apt 4, gate code 1234')
      not like '%1234%',
  'phone, email, street, unit, and gate code are removed'
);

select is(public.redact_listing_text('   '), null, 'blank item text stays empty');

select ok(
  position('item_description' in pg_get_function_result('public.driver_job_feed()'::regprocedure)) > 0
  and position('item_description' in pg_get_function_result('public.driver_browse_jobs()'::regprocedure)) > 0,
  'both driver feeds return the item description'
);

select ok(
  position('pickup_address' in pg_get_functiondef('public.driver_job_feed()'::regprocedure)) = 0
  and position('access_notes' in pg_get_functiondef('public.driver_job_feed()'::regprocedure)) = 0
  and position('customer_phone' in pg_get_functiondef('public.driver_browse_jobs()'::regprocedure)) = 0
  and position('job_private' in pg_get_functiondef('public.driver_browse_jobs()'::regprocedure)) = 0,
  'the feeds do not read private contact fields'
);

select ok(
  not has_function_privilege('anon', 'public.redact_listing_text(text)', 'execute')
  and not has_function_privilege('authenticated', 'public.redact_listing_text(text)', 'execute'),
  'the redaction function is not a public API'
);

select ok(
  not has_function_privilege('anon', 'public.driver_job_feed()', 'execute')
  and has_function_privilege('authenticated', 'public.driver_job_feed()', 'execute'),
  'signed-in users can execute the feed and anon cannot'
);

select finish();

rollback;
