import Link from "next/link";

export function personHref(id: string | null | undefined, role: "customer" | "driver" | string | null | undefined): string | null {
  if (!id) return null;
  if (role === "driver") return `/admin/drivers/${id}`;
  if (role === "customer") return `/admin/customers/${id}`;
  return null;
}

export function PersonLink({
  id,
  role,
  name,
  fallback,
}: {
  id: string | null | undefined;
  role: "customer" | "driver" | string | null | undefined;
  name: string | null | undefined;
  fallback?: string;
}) {
  const label = name?.trim() || fallback || (role === "driver" ? "Driver" : "Customer");
  const href = personHref(id, role);
  if (!id) {
    return <span className="text-muted">{label} unavailable</span>;
  }
  if (!href) {
    return <span>{label}</span>;
  }
  return (
    <Link href={href} className="font-semibold text-brand underline-offset-2 hover:underline">
      {label}
    </Link>
  );
}
