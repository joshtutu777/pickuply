"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { adminNavCurrent } from "@/lib/admin/ops";

const items = [
  { id: "overview", href: "/admin", label: "Dashboard" },
  { id: "requests", href: "/admin/requests", label: "Requests" },
  { id: "drivers", href: "/admin/drivers", label: "Drivers" },
  { id: "customers", href: "/admin/customers", label: "Customers" },
  { id: "messages", href: "/admin/messages", label: "Messages" },
  { id: "texts", href: "/admin/sms", label: "Texts" },
  { id: "late", href: "/admin/attention", label: "Late pickups" },
  { id: "communications", href: "/admin/communications", label: "Communications" },
  { id: "alerts", href: "/admin/notifications", label: "Alerts" },
  { id: "feedback", href: "/admin/feedback", label: "Feedback" },
  { id: "blog", href: "/admin/blog", label: "Blog" },
  { id: "support", href: "/admin/support", label: "Support" },
  { id: "markets", href: "/admin/markets", label: "Markets" },
  { id: "settings", href: "/admin/settings", label: "Settings" },
] as const;

function NavLinks({
  badges,
  current,
  showTestData,
}: {
  badges: { overview: number; requests: number; drivers: number; messages: number; texts: number; alerts: number; feedback: number; support: number };
  current: ReturnType<typeof adminNavCurrent>;
  showTestData: boolean;
}) {
  return (
    <nav aria-label="Admin">
    <ul className="flex flex-col gap-1 p-3">
      {items.map((item) => {
        const count =
          item.id === "overview" || item.id === "requests" || item.id === "drivers" || item.id === "messages" || item.id === "texts" || item.id === "alerts" || item.id === "feedback" || item.id === "support"
            ? badges[item.id]
            : 0;
        const active = current === item.id;
        return (
          <li key={item.id}>
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`flex min-h-12 items-center justify-between gap-3 rounded-2xl px-3 text-base font-semibold ${
                active ? "bg-brand-soft text-brand-dark" : "text-ink hover:bg-paper-raised"
              }`}
            >
              <span>{item.label}</span>
              {count > 0 ? (
                <span className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-full bg-brand px-2 text-sm text-white">
                  {count}
                </span>
              ) : null}
            </Link>
          </li>
        );
      })}
      <li>
        <Link
          href="/admin/finance"
          aria-current={current === "payments" ? "page" : undefined}
          className={`flex min-h-12 items-center rounded-2xl px-3 text-base font-semibold ${
            current === "payments" ? "bg-brand-soft text-brand-dark" : "text-ink hover:bg-paper-raised"
          }`}
        >
          Payments
        </Link>
      </li>
      <li>
        <Link
          href="/admin/requests?stage=jobs"
          aria-current={current === "jobs" ? "page" : undefined}
          className={`flex min-h-12 items-center rounded-2xl px-3 text-base font-semibold ${
            current === "jobs" ? "bg-brand-soft text-brand-dark" : "text-ink hover:bg-paper-raised"
          }`}
        >
          Jobs & Assignments
        </Link>
      </li>
      <li>
        <Link
          href="/admin/funnel"
          aria-current={current === "funnel" ? "page" : undefined}
          className={`flex min-h-12 items-center rounded-2xl px-3 text-base font-semibold ${
            current === "funnel" ? "bg-brand-soft text-brand-dark" : "text-ink hover:bg-paper-raised"
          }`}
        >
          Funnel
        </Link>
      </li>
      <li>
        <Link
          href="/admin/analytics/leads"
          aria-current={current === "leads" ? "page" : undefined}
          className={`flex min-h-12 items-center rounded-2xl px-3 text-base font-semibold ${
            current === "leads" ? "bg-brand-soft text-brand-dark" : "text-ink hover:bg-paper-raised"
          }`}
        >
          Leads
        </Link>
      </li>
      <li>
        <Link
          href="/admin/help"
          aria-current={current === "help" ? "page" : undefined}
          className={`flex min-h-12 items-center rounded-2xl px-3 text-base font-semibold ${
            current === "help" ? "bg-brand-soft text-brand-dark" : "text-ink hover:bg-paper-raised"
          }`}
        >
          Help
        </Link>
      </li>
      <li>
        <Link
          href="/admin/accounts"
          aria-current={current === "accounts" ? "page" : undefined}
          className={`flex min-h-12 items-center rounded-2xl px-3 text-base font-semibold ${
            current === "accounts" ? "bg-brand-soft text-brand-dark" : "text-ink hover:bg-paper-raised"
          }`}
        >
          Accounts
        </Link>
      </li>
      <li>
        <Link
          href="/admin/payouts"
          aria-current={current === "payouts" ? "page" : undefined}
          className={`flex min-h-12 items-center rounded-2xl px-3 text-base font-semibold ${
            current === "payouts" ? "bg-brand-soft text-brand-dark" : "text-ink hover:bg-paper-raised"
          }`}
        >
          Payouts
        </Link>
      </li>
      <li>
        <Link
          href="/admin/health"
          aria-current={current === "health" ? "page" : undefined}
          className={`flex min-h-12 items-center rounded-2xl px-3 text-base font-semibold ${
            current === "health" ? "bg-brand-soft text-brand-dark" : "text-ink hover:bg-paper-raised"
          }`}
        >
          Health
        </Link>
      </li>
      {showTestData ? (
        <li>
          <Link
            href="/admin/test-data"
            aria-current={current === "test" ? "page" : undefined}
            className={`flex min-h-12 items-center rounded-2xl px-3 text-base font-semibold ${
              current === "test" ? "bg-brand-soft text-brand-dark" : "text-ink hover:bg-paper-raised"
            }`}
          >
            Test data
          </Link>
        </li>
      ) : null}
    </ul>
    </nav>
  );
}

export function AdminNav({
  badges,
  showTestData = false,
}: {
  badges: { overview: number; requests: number; drivers: number; messages: number; texts: number; alerts: number; feedback: number; support: number };
  showTestData?: boolean;
}) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const current = adminNavCurrent(pathname, search);

  return (
    <>
      <details className="border-b border-line bg-paper md:hidden">
        <summary className="flex min-h-12 cursor-pointer list-none items-center px-4 text-base font-semibold text-ink">
          Menu
          <span className="ml-2 font-normal text-muted">
            {current === "test" ? "Test data" : current === "health" ? "Health" : items.find((item) => item.id === current)?.label}
          </span>
        </summary>
        <NavLinks badges={badges} current={current} showTestData={showTestData} />
      </details>
      <aside className="hidden w-72 shrink-0 border-r border-line md:block">
        <NavLinks badges={badges} current={current} showTestData={showTestData} />
      </aside>
    </>
  );
}
