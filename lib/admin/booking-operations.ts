export function addressArea(value: string): { zip: string | null; area: string | null } {
  const trimmed = value.trim();
  const zip = trimmed.match(/\b(\d{5})(?:-\d{4})?\b/)?.[1] ?? null;
  const pieces = trimmed.split(",").map((part) => part.trim()).filter(Boolean);
  const city = pieces.length >= 3 ? pieces[pieces.length - 2] : null;
  const area = city && zip ? `${city}, ${zip}` : city ?? (zip ? zip : null);
  return { zip, area };
}

export function emergencyDispatchMessage(input: {
  pickupArea: string;
  dropoffArea: string;
  description: string;
  offerDollars: string;
  pickupTime: string;
}): string {
  return [
    "Pickuply urgent delivery.",
    `Pickup area: ${input.pickupArea}.`,
    `Delivery area: ${input.dropoffArea}.`,
    `Item: ${input.description}.`,
    `Proposed price: ${input.offerDollars}.`,
    `Pickup time: ${input.pickupTime}.`,
    "Reply to this text if you can take it. The exact address is sent only after you are assigned.",
  ].join(" ");
}
