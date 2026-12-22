import { describe, expect, it } from "vitest";
import { ForgePostError, retryAfterHintMs, reviewPostMarker } from "./reviewerHelpers.js";

describe("retryAfterHintMs", () => {
  it.each([
    ["429 Rate limit reached. Please try again in 20s.", 20_000],
    ["Please try again in 1.5s", 1_500],
    ["try again in 450ms", 450],
    ["rate_limit_error: retry after 2 minutes", 120_000],
    ["HTTP 429 Retry-After: 30", 30_000],
    ["usage limit reached, resets in 1h 30m", 5_400_000],
    ["Try again in 2 hours 13 minutes", 7_980_000],
    ["try again in 2m30s", 150_000],
  ])("reads %j", (message, ms) => {
    expect(retryAfterHintMs(message)).toBe(ms);
  });

  it("is undefined when the error names no wait", () => {
    expect(retryAfterHintMs("529 overloaded_error")).toBeUndefined();
    expect(retryAfterHintMs("please try again later")).toBeUndefined();
    expect(retryAfterHintMs("try again in a bit")).toBeUndefined();
  });
});

describe("ForgePostError", () => {
  it("is worth a retry when the forge was busy or the answer was lost, not when it refused", () => {
    expect(new ForgePostError("Bad Gateway", 502).transient).toBe(true);
    expect(new ForgePostError("slow down", 429).transient).toBe(true);
    expect(new ForgePostError("socket hang up", undefined, true).transient).toBe(true);
    expect(new ForgePostError("Bad credentials", 401).transient).toBe(false);
    expect(new ForgePostError("Unprocessable", 422).transient).toBe(false);
  });
});

describe("reviewPostMarker", () => {
  it("is an HTML comment with only safe characters", () => {
    expect(reviewPostMarker("a1b2-c3 --><script>")).toBe("<!-- locus-review:a1b2-c3-script -->");
  });
});
