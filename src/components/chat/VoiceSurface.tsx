import { Suspense, useState, type ReactNode } from "react";

export function VoiceSurface({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  // Mount on demand and keep the controlled dialog mounted for its exit.
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  if (!open && !opened) return null;
  return <Suspense fallback={null}>{children}</Suspense>;
}
