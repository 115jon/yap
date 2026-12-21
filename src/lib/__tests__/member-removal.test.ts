import { describe, expect, it } from "vitest";

import { memberRemovalRefusal } from "@/lib/member-removal";
import { PERMISSIONS } from "@/lib/permissions";

const facts = {
  actorId: "actor",
  targetId: "target",
  ownerId: "owner",
  actorPermissions: PERMISSIONS.KICK_MEMBERS | PERMISSIONS.BAN_MEMBERS,
  actorTopPosition: 5,
  targetTopPosition: 1,
};
const admin = { actorPermissions: PERMISSIONS.ADMINISTRATOR };
const owner = {
  actorId: "owner",
  actorPermissions: 0,
  actorTopPosition: 0,
};

describe.each(["kick", "ban"] as const)(
  "memberRemovalRefusal: %s",
  (action) => {
    it.each([
      ["a lower member", {}, null],
      ["an equal member", { targetTopPosition: 5 }, "rank"],
      ["a higher member", { targetTopPosition: 8 }, "rank"],
      [
        "an administrator vs an equal",
        { ...admin, targetTopPosition: 5 },
        "rank",
      ],
      ["an administrator vs a lower", admin, null],
      ["without the permission", { actorPermissions: 0 }, "permission"],
      ["yourself", { targetId: "actor" }, "self"],
      ["the owner", { targetId: "owner", targetTopPosition: 0 }, "owner"],
      ["an owner with no role", { ...owner, targetTopPosition: 8 }, null],
      ["the owner on themself", { ...owner, targetId: "owner" }, "self"],
    ] as const)("%s", (_, change, refusal) => {
      expect(memberRemovalRefusal(action, { ...facts, ...change })).toBe(
        refusal,
      );
    });
  },
);
