import { contactAfterAssignment, factText, itemPhotoLabel, type StructuredItem } from "@/lib/driver/feed-card";
import { listingDescription } from "@/lib/driver/listing-text";

function Line({ text }: { text: string }) {
  return <p className="text-base text-ink">{text}</p>;
}

export function ListingBody({
  description,
  item,
  loadName,
  materials,
  specialItems,
  notes,
  photos,
  showEmptyPhotos,
}: {
  description: string | null;
  item: StructuredItem;
  loadName: string | null;
  materials: string | null;
  specialItems: string | null;
  notes: string | null;
  photos: string[];
  showEmptyPhotos: boolean;
}) {
  const written = listingDescription(description);
  const missingDescription = written === "No item description";
  return (
    <div className="grid gap-2">
      <p className={missingDescription ? "text-base text-muted" : "text-lg font-semibold text-ink break-words"}>{written}</p>
      <Line text={factText("Type", item.type, true)} />
      <Line text={factText("Quantity", item.quantity, item.quantityListed)} />
      <Line text={factText("Approximate size", item.size, item.sizeListed)} />
      <Line text={factText("Special handling", item.handling, true)} />
      {loadName ? <Line text={factText("Load", loadName, true)} /> : null}
      {materials ? <Line text={factText("Materials", materials, true)} /> : null}
      {specialItems ? <Line text={factText("Special items", specialItems, true)} /> : null}
      {notes ? <Line text={factText("Instructions", notes, true)} /> : null}
      {photos.length > 0 ? (
        <ul className="grid grid-cols-3 gap-2">
          {photos.map((url) => (
            <li key={url} className="min-w-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt="Item photo" className="aspect-square w-full rounded-2xl object-cover" />
            </li>
          ))}
        </ul>
      ) : showEmptyPhotos ? (
        <p className="text-base text-muted">{itemPhotoLabel(0)}</p>
      ) : null}
      <p className="text-base text-muted">{contactAfterAssignment}</p>
    </div>
  );
}
