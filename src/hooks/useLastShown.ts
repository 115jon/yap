import { useState } from "react";

/**
 * `value`, or the last one there was once it is null: what a dialog goes on
 * saying while it animates out. Only for what is shown: an action must read
 * `value` itself, or do nothing once the dialog is closed.
 */
export function useLastShown<T>(value: T | null): T | null {
  const [last, setLast] = useState(value);
  if (value !== null && value !== last) setLast(value);
  return value ?? last;
}
