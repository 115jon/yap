import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isSuspended: vi.fn(),
  pendingDeletionDate: vi.fn(),
}));

vi.mock("@tanstack/react-start/server", () => ({
  getRequestHeader: () => undefined,
}));
vi.mock("@/lib/console-logger", () => ({
  clog: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/lib/suspension", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/suspension")>()),
  isSuspended: mocks.isSuspended,
}));
vi.mock("@/lib/account-deletion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/account-deletion")>()),
  pendingDeletionDate: mocks.pendingDeletionDate,
}));
vi.mock("@/lib/kova-auth-server", () => ({
  requestCredentials: () => ({ authorization: "Bearer t", cookie: null }),
  checkCredentials: async () => ({
    status: "signed-in",
    user: { id: "user-1" },
    session: { id: "session-1" },
  }),
}));

import { accountGateRefusal, requireAuth } from "@/lib/api-helpers";

beforeEach(() => {
  mocks.isSuspended.mockReset();
  mocks.isSuspended.mockResolvedValue(false);
  mocks.pendingDeletionDate.mockReset();
  mocks.pendingDeletionDate.mockResolvedValue(null);
});

describe("requireAuth account gate", () => {
  it("refuses a suspended account by default", async () => {
    mocks.isSuspended.mockResolvedValue(true);
    const response = await requireAuth();
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(403);
    expect(await (response as Response).json()).toMatchObject({
      code: "ACCOUNT_SUSPENDED",
    });
  });

  it("refuses an account waiting for deletion unless the route allows it", async () => {
    mocks.pendingDeletionDate.mockResolvedValue("2099-01-01T00:00:00.000Z");
    const refused = await requireAuth();
    expect((refused as Response).status).toBe(403);
    expect(
      await requireAuth(undefined, { allowPendingDeletion: true }),
    ).toEqual({ userId: "user-1" });
  });

  it("reads neither check when the route defers the gate", async () => {
    mocks.isSuspended.mockResolvedValue(true);
    mocks.pendingDeletionDate.mockResolvedValue("2099-01-01T00:00:00.000Z");

    expect(await requireAuth(undefined, { deferAccountGate: true })).toEqual({
      userId: "user-1",
    });
    expect(mocks.isSuspended).not.toHaveBeenCalled();
    expect(mocks.pendingDeletionDate).not.toHaveBeenCalled();
  });
});

describe("accountGateRefusal", () => {
  it("is null for an account in good standing", async () => {
    expect(await accountGateRefusal("user-1")).toBeNull();
  });

  it("starts both reads before waiting on either", async () => {
    let releaseSuspension: () => void = () => {};
    mocks.isSuspended.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          releaseSuspension = () => resolve(false);
        }),
    );

    const pending = accountGateRefusal("user-1");
    await Promise.resolve();
    expect(mocks.pendingDeletionDate).toHaveBeenCalledOnce();

    releaseSuspension();
    expect(await pending).toBeNull();
  });

  it("answers suspended before pending deletion", async () => {
    mocks.isSuspended.mockResolvedValue(true);
    mocks.pendingDeletionDate.mockResolvedValue("2099-01-01T00:00:00.000Z");
    const response = await accountGateRefusal("user-1");
    expect(await response?.json()).toMatchObject({ code: "ACCOUNT_SUSPENDED" });
  });
});
