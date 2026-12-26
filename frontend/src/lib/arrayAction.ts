import type { ArrayAction } from "../types";

// Only definitive native array states expose a state-changing action.
export function arrayActionForState(state:unknown):ArrayAction|null {
  return state==="STARTED"?"stop":state==="STOPPED"?"start":null;
}
