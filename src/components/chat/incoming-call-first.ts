import { toast } from "@/components/ui/toast";

/** Why another call cannot start or be joined while someone is ringing. */
export function sayIncomingCallFirst() {
  toast.info("Answer or decline the incoming call first.", {
    id: "start-call",
    account: true,
  });
}
