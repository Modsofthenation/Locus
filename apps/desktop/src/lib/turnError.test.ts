import { describe, expect, it } from "vitest";
import { classifyTurnError } from "./turnError";

const kind = (text: string) => classifyTurnError(text)?.kind ?? null;

describe("classifyTurnError", () => {
  it("recognises rate limits and overload", () => {
    expect(kind("429 Too Many Requests")).toBe("rate_limit");
    expect(kind("Rate limit reached for gpt-4.1 in organization")).toBe("rate_limit");
    expect(
      kind('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'),
    ).toBe("rate_limit");
    expect(kind("Provider returned 529")).toBe("rate_limit");
  });

  it("recognises auth failures", () => {
    expect(kind("401 Unauthorized")).toBe("auth");
    expect(kind("Incorrect API key provided: sk-...")).toBe("auth");
    expect(kind("invalid x-api-key")).toBe("auth");
    expect(kind("HTTP 403: forbidden")).toBe("auth");
  });

  it("recognises timeouts and network errors", () => {
    expect(kind("Request timed out")).toBe("network");
    expect(kind("fetch failed")).toBe("network");
    expect(kind("connect ECONNREFUSED 127.0.0.1:11434")).toBe("network");
  });

  it("recognises context-length errors", () => {
    expect(kind("This model's maximum context length is 128000 tokens")).toBe("context");
    expect(kind("prompt is too long: 210000 tokens > 200000 maximum")).toBe("context");
  });

  it("recognises spend and budget caps before the 429 they may carry", () => {
    expect(kind("429 You exceeded your current quota, please check your plan")).toBe("budget");
    expect(kind("Budget reached: this chat ($5.00 / $5.00 today).")).toBe("budget");
    expect(kind("Project spend cap ($10.00) reached")).toBe("budget");
  });

  it("gives a title and hint", () => {
    const info = classifyTurnError("429 Too Many Requests");
    expect(info?.title).toBeTruthy();
    expect(info?.hint).toBeTruthy();
  });

  it("ignores ordinary system notes", () => {
    expect(kind("Guest is starting…")).toBeNull();
    expect(kind("Bound to repo acme/app")).toBeNull();
    expect(kind("")).toBeNull();
    expect(
      kind(
        "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
      ),
    ).toBeNull();
    expect(kind(undefined as unknown as string)).toBeNull();
  });
});
