import { z } from "zod";

const eventPayloadSchema = z.record(
  z.string().min(1).max(80),
  z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()]),
).refine((payload) => Object.keys(payload).length <= 20, "Event payload has too many fields.");

export const businessEventMessageSchema = z.object({
  eventId: z.string().uuid(),
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
  name: z.enum(["order.created", "sales.threshold_reached"]),
  payload: eventPayloadSchema,
}).strict();

export type BusinessEventMessage = z.infer<typeof businessEventMessageSchema>;
export type DeliveryClaim = "claimed" | "done" | "refused" | "busy";
export type EventDeliveryStore = {
  claim(event: BusinessEventMessage): Promise<DeliveryClaim>;
  complete(event: BusinessEventMessage): Promise<void>;
  fail(event: BusinessEventMessage, error: string): Promise<void>;
};

export type EventDeliveryResult = "delivered" | "duplicate" | "tenant_mismatch" | "refused" | "busy";

/** Tenant check and durable claim happen before a consumer's side effect. */
export async function processEventOnce(
  event: BusinessEventMessage,
  authorizedOrgId: string,
  store: EventDeliveryStore,
  deliver: (event: BusinessEventMessage) => Promise<void>,
): Promise<EventDeliveryResult> {
  if (event.orgId !== authorizedOrgId) return "tenant_mismatch";

  const claim = await store.claim(event);
  if (claim === "done") return "duplicate";
  if (claim === "refused") return "refused";
  if (claim === "busy") return "busy";

  try {
    await deliver(event);
    await store.complete(event);
    return "delivered";
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : "Event delivery failed.";
    await store.fail(event, message);
    throw error;
  }
}
