/** The circular driver picture used on an offer and on the booked job. */
export function DriverPortrait({ name, photoUrl }: { name: string; photoUrl?: string | null }) {
  if (photoUrl) {
    return (
      // Signed URL for this driver's profile picture.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={photoUrl} alt="" className="h-14 w-14 shrink-0 rounded-full object-cover" />
    );
  }
  const initial = name.trim().slice(0, 1) || "D";
  return (
    <span
      aria-hidden="true"
      className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-brand-soft font-semibold text-brand"
    >
      {initial}
    </span>
  );
}
