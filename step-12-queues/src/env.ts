import type { AuthEnv } from "./auth";
import type { UserState } from "./user-state";
import type { OrderImportBatchMessage } from "./order-imports";

export interface Env extends AuthEnv {
  USER_STATE: DurableObjectNamespace<UserState>;
  ORDER_IMPORTS: Queue<OrderImportBatchMessage>;
}
