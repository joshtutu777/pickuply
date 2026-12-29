import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { BackLink } from "@/components/back-link";
import { OfferChoices, type OfferSummary } from "@/components/request/offer-choices";
import { PayPanel } from "@/components/request/pay-panel";
import { BookingConfirmed } from "@/components/request/booking-confirmed";
import { DeliveryArrivedCard } from "@/components/account/delivery-arrived";
import { ItemDecision } from "@/components/request/item-decision";
import { JobStatusWatch } from "@/components/request/job-status-watch";
import { JobReceipt } from "@/components/request/job-receipt";
import { JobMissing, JobStatus, JobUnavailable } from "@/components/request/job-status";
import { JobMessages } from "@/components/messages/job-messages";
import { DetailReply } from "@/components/request/detail-reply";
import { PickupProof, ProofGallery } from "@/components/request/proof-gallery";
import { ReviewPanel } from "@/components/reviews/review-panel";
import { TipPanel } from "@/components/tips/tip-panel";
import { reconcileTipCheckout } from "@/lib/payments/tips";
import { ReportForm } from "@/components/request/report-form";
import { JobSignals } from "@/components/analytics/job-signals";
import { ScrollOnValue } from "@/components/scroll-restore";
import { getOptionalSession } from "@/lib/auth/session";
import { getAssignedDriverCard, signDriverPhoto } from "@/lib/data/driver-card";
import { awaitingDeliveryFor } from "@/lib/data/awaiting-confirmation";
import { readJobDetail } from "@/lib/data/job-queries";
import { measureTrip } from "@/lib/maps/route";
import { getQuoteNotice } from "@/lib/data/quote";
import { formatUsDay } from "@/lib/time/when";
import { customerRequestEntry, emptyOfferMessage } from "@/lib/jobs/customer-request";
import { buildJobTracker } from "@/lib/jobs/tracker";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Request",
};

export default function JobPage({ params, searchParams }: PageProps<"/jobs/[id]">) {
  return (
    <Suspense
      fallback={
        <main className="mx-auto w-full max-w-xl flex-1 px-4 py-10 text-lg text-muted">
          Loading this request.
        </main>
      }
    >
      <JobEntry params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function JobEntry({
  params,
  searchParams,
}: {
  params: PageProps<"/jobs/[id]">["params"];
  searchParams: PageProps<"/jobs/[id]">["searchParams"];
}) {
  await connection();
  const { id } = await params;
  const query = await searchParams;
  const session = await getOptionalSession();
  const entry = customerRequestEntry(id, session != null);
  if (entry === "invalid") return <JobMissing />;
  if (entry === "sign-in") redirect(`/login?next=${encodeURIComponent(`/jobs/${id}`)}`);
  const loaded = await readJobDetail(id);
  if (loaded.unavailable) return <JobUnavailable id={id} />;
  if (loaded.assignedDriver && session?.role === "driver") redirect(`/driver/jobs/${id}`);
  const job = loaded.job;
  if (!job) return <JobMissing />;
  const [notice, driver] = await Promise.all([
    getQuoteNotice(id),
    job.assigned_driver_id ? getAssignedDriverCard(id) : Promise.resolve(null),
  ]);
  let offers: OfferSummary[] = [];
  let offerError = false;
  let detailRequest: { items: string[]; note: string } | null = null;
  let livePayment = false;
  let checkoutAttempt = 0;
  let testJob = false;
  let bookingThreadId: string | null = null;
  let tipProcessing = false;
  const paymentConfirmed = ["authorized", "paid", "captured"].includes(job.payment_status ?? "");
  try {
    const supabase = await createClient();
    const testRow = await supabase.from("jobs").select("is_test").eq("id", id).maybeSingle();
    testJob = testRow.data?.is_test === true;
    if (session?.role === "customer") {
      const payment = await supabase
        .from("job_payments")
        .select("stripe_livemode, checkout_attempt")
        .eq("job_id", id)
        .maybeSingle();
      livePayment = payment.data?.stripe_livemode === true;
      checkoutAttempt = payment.data?.checkout_attempt ?? 0;
      const { data, error } = await supabase.rpc("offer_summaries", { target_job: id });
      if (error) offerError = true;
      else {
        const rows = (data ?? []) as (OfferSummary & { driver_photo_path?: string | null })[];
        offers = await Promise.all(
          rows.map(async ({ driver_photo_path, ...offer }) => ({
            ...offer,
            photoUrl: await signDriverPhoto(supabase, driver_photo_path ?? null),
          })),
        );
      }
      if (session?.role === "customer" && job.status === "completed") {
        const tipState = await reconcileTipCheckout(id).catch(() => "processing" as const);
        tipProcessing = tipState === "processing";
      }
      if (query.paid === "return" && paymentConfirmed) {
        const thread = await supabase.rpc("job_thread", { target_job: id });
        bookingThreadId = typeof thread.data === "string" ? thread.data : null;
      }
      const details = await supabase.rpc("open_detail_request", { target_job: id });
      if (details.data && typeof details.data === "object") {
        const body = details.data as { items?: unknown; note?: unknown };
        detailRequest = {
          items: Array.isArray(body.items) ? body.items.filter((item): item is string => typeof item === "string") : [],
          note: typeof body.note === "string" ? body.note : "",
        };
      }
    }
  } catch {
    offerError = true;
    offers = [];
  }
  const pickup =
    job.private?.pickup_lat != null && job.private.pickup_lng != null
      ? { lat: job.private.pickup_lat, lng: job.private.pickup_lng }
      : null;
  const dropoff =
    job.private?.dropoff_lat != null && job.private.dropoff_lng != null
      ? { lat: job.private.dropoff_lat, lng: job.private.dropoff_lng }
      : null;
  const route = await measureTrip(pickup, dropoff);
  const arrival = session?.role === "customer" ? await awaitingDeliveryFor(id) : null;
  const payReady =
    session?.role === "customer" &&
    job.status === "assigned" &&
    job.price_cents != null &&
    job.driver_pay_cents != null &&
    job.platform_fee_cents != null &&
    job.service_fee_cents != null;
  return (
    <>
      <ScrollOnValue value={`${job.status}:${job.payment_status ?? ""}`} />
      {session?.role === "customer" ? <JobStatusWatch jobId={id} status={job.status} /> : null}
      {session?.role === "customer" && query.paid === "return" && paymentConfirmed ? (
        <BookingConfirmed jobId={id} driverName={driver?.firstName ?? null} threadId={bookingThreadId} />
      ) : null}
      <div className="mx-auto w-full max-w-xl px-4 pt-4">
        <BackLink href="/account/jobs" label="Jobs" />
      </div>
      {arrival ? (
        <div className="mx-auto w-full max-w-xl px-4 pt-4">
          <DeliveryArrivedCard {...arrival} />
        </div>
      ) : null}
      <JobStatus
        job={job}
        routeLine={route.line}
        notice={notice}
        canRespond={session?.role === "customer"}
        error={typeof query.error === "string" ? query.error : undefined}
        tracker={buildJobTracker({
          service: job.service,
          status: job.status,
          pricingMethod: job.pricing_method,
          paymentStatus: job.payment_status,
          createdAt: job.created_at,
          dumpFeeCents: job.dump_fee_cents,
          requireDisposalReceipt: job.require_disposal_receipt,
          hasDumpReceipt: job.has_dump_receipt,
          events: job.events.map((event) => ({
            type: event.type,
            createdAt: event.created_at,
            toStatus: event.to_status,
          })),
        })}
        driver={driver}
        offers={
          session?.role === "customer" &&
          ["assigned", "en_route", "arrived", "item_check", "in_transit", "delivered", "completed", "disputed"].includes(job.status) ? (
            <p className="text-base text-ink">
              {driver ? `${driver.firstName} is booked.` : "A driver is booked."} New offers are closed.
            </p>
          ) : session?.role === "customer" ? (
            offerError ? (
              <div className="space-y-3">
                <p role="alert" className="text-base text-danger">We couldn&apos;t load offers.</p>
                <Link href={`/jobs/${id}`} className="inline-flex min-h-12 items-center font-semibold text-brand">
                  Try again
                </Link>
              </div>
            ) : offers.length > 0 ? (
              <OfferChoices jobId={id} offers={offers} timeZone={job.timeZone} />
            ) : (
              <p className="text-base text-ink">{emptyOfferMessage(job.status)}</p>
            )
          ) : (
            <p className="text-base text-muted">No offers to review.</p>
          )
        }
        support={
          <>
            <div id="messages">
              <JobMessages jobId={id} />
            </div>
            {job.status !== "item_check" && job.status !== "delivered" ? <ProofGallery jobId={id} /> : null}
            <p className="mt-2">
              <Link href="/help" className="inline-flex min-h-12 items-center font-semibold text-brand">
                Help
              </Link>
            </p>
          </>
        }
        footer={
          <>
            {session && job.status === "completed" ? (
              <ReviewPanel
                jobId={id}
                userId={session.userId}
                nextPath={`/jobs/${id}`}
                skipHref="/account"
                canModerate={session.role === "admin"}
              />
            ) : null}
            {session?.role === "customer" && job.status === "completed" ? (
              <TipPanel
                jobId={id}
                driverFirstName={driver?.firstName ?? null}
                processing={tipProcessing}
                tipNotice={
                  query.tip === "invalid"
                    ? "Enter a tip from $1 to $200."
                    : query.tip === "cancel"
                      ? "The tip checkout was canceled. You can try again."
                      : typeof query.reason === "string"
                        ? query.reason
                        : null
                }
              />
            ) : null}
            {session?.role === "customer" && job.price_cents != null && job.status !== "requested" ? (
              <JobReceipt
                jobId={id}
                service={job.service}
                when={formatUsDay(job.updated_at.slice(0, 10))}
                driverFirstName={driver?.firstName ?? null}
                driverSubtotalCents={
                  job.driver_pay_cents == null ? null : job.driver_pay_cents + (job.platform_fee_cents ?? 0)
                }
                serviceFeeCents={job.service_fee_cents}
                totalCents={job.price_cents}
                tripFeeCents={job.trip_fee_cents}
                refundedCents={job.refunded_cents ?? 0}
                paymentStatus={job.payment_status}
                canCancel={job.status === "assigned"}
              />
            ) : null}
          </>
        }
        review={
          session?.role === "customer" && job.status === "in_transit" ? (
            <ReportForm jobId={id} />
          ) : session?.role === "customer" && job.status === "item_check" ? (
            <>
              <PickupProof jobId={id} />
              <ItemDecision jobId={id} embedded />
              <ReportForm jobId={id} />
            </>
          ) : null
        }
      >
        {payReady ? (
          <PayPanel
            jobId={id}
            driverPayCents={job.driver_pay_cents!}
            platformFeeCents={job.platform_fee_cents!}
            serviceFeeCents={job.service_fee_cents!}
            totalCents={job.price_cents!}
            paymentStatus={job.payment_status}
            minutesLeft={
              job.payment_due_at
                ? Math.max(0, Math.ceil((new Date(job.payment_due_at).getTime() - new Date().getTime()) / 60000))
                : 0
            }
            windowOpen={job.payment_due_at != null && new Date(job.payment_due_at).getTime() > new Date().getTime()}
            returning={query.paid === "return"}
            isTest={testJob}
          />
        ) : null}
      </JobStatus>
      <JobSignals
        jobId={id}
        service={job.service}
        status={job.status}
        paymentStatus={job.payment_status}
        totalCents={job.price_cents}
        checkoutAttempt={checkoutAttempt}
        live={livePayment}
        isTest={testJob}
        returning={query.paid === "return"}
        tracked={typeof query.tracked === "string" ? query.tracked : null}
        offers={offers.map((offer) => ({ offer_id: offer.offer_id, viewed: offer.viewed }))}
      />
      {query.saved === "1" ? (
        <p className="mx-auto mt-3 w-full max-w-xl px-4 text-base text-ink">Your answers were sent.</p>
      ) : null}
      {detailRequest && detailRequest.items.length > 0 ? (
        <DetailReply jobId={id} items={detailRequest.items} note={detailRequest.note} />
      ) : null}
    </>
  );
}
