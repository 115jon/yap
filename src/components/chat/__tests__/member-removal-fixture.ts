import { PERMISSIONS } from "@/lib/permissions";
import type { Role, User } from "@/lib/types";
import { useChatStore } from "@/stores/chat-store";

const MOD = PERMISSIONS.KICK_MEMBERS | PERMISSIONS.BAN_MEMBERS;

function role(position: number, permissions = 0): Role {
  return {
    id: `r-${position}-${permissions}`,
    name: `Role ${position}`,
    permissions,
    position,
    is_default: false,
  } as Role;
}

export const modRoles = [role(5, MOD)];
export const adminRoles = [role(5, PERMISSIONS.ADMINISTRATOR)];
export const lowAdminRoles = [role(1, PERMISSIONS.ADMINISTRATOR)];

function user(name: string): User {
  return { id: `u-${name}`, username: name, status: "online" } as User;
}

export const me = user("me");
export const people = {
  owner: user("owner"),
  lower: user("lower"),
  equal: user("equal"),
  /** Highest role listed last. */
  higher: user("higher"),
  admin: user("admin"),
  /** No roles field at all. */
  bare: user("bare"),
};

const others = [
  { user: people.owner, roles: [] },
  { user: people.lower, roles: [role(1)] },
  { user: people.equal, roles: [role(5)] },
  { user: people.higher, roles: [role(1), role(8)] },
  { user: people.admin, roles: adminRoles },
  { user: people.bare },
];

/** Holds only one of the two rights. */
export const kickOnlyRoles = [role(5, PERMISSIONS.KICK_MEMBERS)];
export const banOnlyRoles = [role(5, PERMISSIONS.BAN_MEMBERS)];

/** Your rights, and what a lower member's menu offers for them. */
export const rights: Array<[string, Role[], string[]]> = [
  ["both rights", modRoles, ["Kick", "Ban"]],
  ["the Kick right only", kickOnlyRoles, ["Kick"]],
  ["the Ban right only", banOnlyRoles, ["Ban"]],
  ["neither right", [], []],
];

/** A menu's actions in order, with "-" where a divider is drawn. */
export function menuOutline() {
  const menu = document.querySelector('[role="menu"]')!;
  return Array.from(
    menu.querySelectorAll('[role="menuitem"], [role="separator"]'),
    (el) =>
      el.getAttribute("role") === "separator" ? "-" : el.textContent!.trim(),
  );
}

/** Puts a server on the store with you as `myRoles`; the owner is `ownerId`. */
export function seedServer(
  myRoles: Role[],
  {
    ownerId = people.owner.id,
    activeServerId = "s-1",
  }: { ownerId?: string; activeServerId?: string } = {},
) {
  const members = [{ user: me, roles: myRoles }, ...others];
  useChatStore.setState({
    user: me,
    activeServerId,
    servers: [{ id: "s-1", name: "Studio", owner_id: ownerId }],
    members,
  } as never);
  return members;
}

/** Who you are, against whom, and whether removal is offered. */
export const cases: Array<
  [string, Role[], string | undefined, keyof typeof people, boolean]
> = [
  ["a lower member", modRoles, undefined, "lower", true],
  ["a member with no roles", modRoles, undefined, "bare", true],
  ["an equal member", modRoles, undefined, "equal", false],
  ["a higher member", modRoles, undefined, "higher", false],
  ["the owner", modRoles, undefined, "owner", false],
  ["an equal administrator", adminRoles, undefined, "admin", false],
  ["an administrator, as an owner with no role", [], me.id, "admin", true],
  [
    "an administrator, as an owner ranked below them",
    lowAdminRoles,
    me.id,
    "admin",
    true,
  ],
  ["anyone, without the permission", [], undefined, "lower", false],
];
