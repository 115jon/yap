import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  carriedAssetsBucketName,
  PREVIEW_CARRIED_ASSETS_BUCKET,
  PROD_CARRIED_ASSETS_BUCKET,
} from "../../../infra/stages";

/** The bucket_name a wrangler.toml table array binds under `binding`. */
function boundName(
  toml: string,
  table: string,
  binding: string,
): string | undefined {
  for (const block of toml.split(/^(?=\[)/m)) {
    if (!block.startsWith(`[[${table}]]`)) continue;
    const lines = block.split(/\r?\n/).map((line) => line.trim());
    if (!lines.includes(`binding = "${binding}"`)) continue;
    return /^bucket_name\s*=\s*"([^"]+)"\s*$/m.exec(block)?.[1];
  }
  return undefined;
}

describe("carried-assets bucket per stage", () => {
  it("gives production's name to the prod stage only", () => {
    expect(carriedAssetsBucketName("prod")).toBe(PROD_CARRIED_ASSETS_BUCKET);
    for (const stage of [
      "preview",
      "pr-12",
      "mobile-dev",
      "scratch",
      "jon",
      "prod-2",
      "Prod",
    ]) {
      expect(carriedAssetsBucketName(stage)).not.toBe(
        PROD_CARRIED_ASSETS_BUCKET,
      );
    }
  });

  it("gives the shared preview its own name, and other stages a bucket of their own", () => {
    expect(carriedAssetsBucketName("preview")).toBe(
      PREVIEW_CARRIED_ASSETS_BUCKET,
    );
    expect(PREVIEW_CARRIED_ASSETS_BUCKET).not.toBe(PROD_CARRIED_ASSETS_BUCKET);
    // Unnamed: the stack names it from the stage, so it cannot be production's.
    for (const stage of ["pr-12", "mobile-dev", "scratch"]) {
      expect(carriedAssetsBucketName(stage)).toBeUndefined();
    }
  });

  it("is its own bucket, bound under the same names in wrangler.toml", () => {
    const toml = readFileSync(
      new URL("../../../wrangler.toml", import.meta.url),
      "utf8",
    );
    const prod = boundName(toml, "r2_buckets", "CARRIED_ASSETS");
    const preview = boundName(toml, "previews.r2_buckets", "CARRIED_ASSETS");
    expect(prod).toBe(PROD_CARRIED_ASSETS_BUCKET);
    expect(preview).toBe(PREVIEW_CARRIED_ASSETS_BUCKET);
    // Never the attachments bucket.
    const prodAttachments = boundName(toml, "r2_buckets", "BUCKET");
    const previewAttachments = boundName(toml, "previews.r2_buckets", "BUCKET");
    expect(prodAttachments).toBeTruthy();
    expect(previewAttachments).toBeTruthy();
    expect(prod).not.toBe(prodAttachments);
    expect(preview).not.toBe(previewAttachments);
  });
});
