import { afterEach, describe, expect, it, vi } from "vitest";

import { logReplicaRead } from "@/lib/d1-replica-log";

describe("logReplicaRead", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs where a sampled read was served", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    logReplicaRead(
      "servers.search",
      {
        served_by_region: "WEUR",
        served_by_colo: "FRA",
        served_by_primary: false,
        timings: { sql_duration_ms: 0.4 },
      },
      () => 0,
    );
    expect(info).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(String(info.mock.calls[0]?.[0]));
    expect(entry).toMatchObject({
      message: "D1 replica read",
      route: "servers.search",
      served_by_region: "WEUR",
      served_by_colo: "FRA",
      served_by_primary: false,
      sql_duration_ms: 0.4,
    });
  });

  it("skips reads outside the sample and reads without meta", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    logReplicaRead("servers.search", { served_by_region: "ENAM" }, () => 0.5);
    logReplicaRead("servers.search", undefined, () => 0);
    expect(info).not.toHaveBeenCalled();
  });
});
