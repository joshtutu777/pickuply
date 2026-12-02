import { DeliveryCount } from "@/components/landing/delivery-count";
import { publicDeliveryCount } from "@/lib/marketing/delivery-count-load";

export async function HomeDeliveryCount() {
  const total = await publicDeliveryCount();
  return <DeliveryCount total={total} />;
}
