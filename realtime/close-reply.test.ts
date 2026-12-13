import { describe, expect, it } from "vitest";

import { closeReplyCode, isSendableCloseCode } from "./close-reply";

describe("closeReplyCode", () => {
  it.each([1000, 1001, 1002, 1003, 1007, 1011, 1014, 3000, 4004, 4999])(
    "echoes %i",
    (code) => {
      expect(isSendableCloseCode(code)).toBe(true);
      expect(closeReplyCode(code)).toBe(code);
    },
  );

  it.each([1004, 1005, 1006, 1015, 1016, 2999, 5000, 0, -1, 1000.5, NaN])(
    "answers %s with a normal closure",
    (code) => {
      expect(isSendableCloseCode(code)).toBe(false);
      expect(closeReplyCode(code)).toBe(1000);
    },
  );
});
