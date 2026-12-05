import type { AuthEnv } from "./auth";
import type { UserState } from "./user-state";

export interface Env extends AuthEnv {
  USER_STATE: DurableObjectNamespace<UserState>;
}
