import { EventEmitter } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  DapClient,
  listenOrKillDebugpy,
  parseDebugpyListen,
  waitDebugpyListen,
} from "./workspaceDap.js";

class FakeChild extends EventEmitter {
  stderr = new EventEmitter();
  stdout = new EventEmitter();
  killed: NodeJS.Signals | boolean | undefined;
  kill(signal?: NodeJS.Signals): boolean {
    this.killed = signal ?? true;
    return true;
  }
}

describe("parseDebugpyListen", () => {
  it("reads a labeled loopback listen line", () => {
    expect(parseDebugpyListen("Listening for debugpy client at 127.0.0.1:5678")).toEqual({
      host: "127.0.0.1",
      port: 5678,
    });
  });

  it("ignores a public IP:port in early logs", () => {
    expect(parseDebugpyListen("connecting 8.8.8.8:53")).toBeUndefined();
  });

  it("accepts a bare loopback endpoint as fallback", () => {
    expect(parseDebugpyListen("debug adapter 127.0.0.1:9123")).toEqual({
      host: "127.0.0.1",
      port: 9123,
    });
  });
});

describe("waitDebugpyListen", () => {
  it("resolves from stderr and times out without a listen line", async () => {
    const child = new FakeChild();
    const pending = waitDebugpyListen(
      child as unknown as Parameters<typeof waitDebugpyListen>[0],
      40,
    );
    child.stderr.emit("data", Buffer.from("Listening for debugpy client at 127.0.0.1:5999"));
    await expect(pending).resolves.toEqual({ host: "127.0.0.1", port: 5999 });

    const quiet = new FakeChild();
    await expect(
      waitDebugpyListen(quiet as unknown as Parameters<typeof waitDebugpyListen>[0], 30),
    ).rejects.toThrow(/did not start listening/);
  });

  it("kills the child when listen fails", async () => {
    const child = new FakeChild();
    await expect(
      listenOrKillDebugpy(child as unknown as Parameters<typeof listenOrKillDebugpy>[0], 20),
    ).rejects.toThrow(/did not start listening/);
    expect(child.killed).toBe("SIGKILL");
  });
});

describe("DapClient", () => {
  it("expands variables and evaluates a watch", async () => {
    const answers: Record<string, unknown> = {
      variables: { variables: [{ name: "a", value: "{...}", variablesReference: 9 }] },
      evaluate: { result: "3", variablesReference: 0 },
    };
    const server = createServer((socket) => {
      socket.on("data", (chunk) => {
        const req = JSON.parse(chunk.toString("utf8").split("\r\n\r\n")[1]!) as {
          seq: number;
          command: string;
        };
        const body = JSON.stringify({
          type: "response",
          request_seq: req.seq,
          success: true,
          body: answers[req.command],
        });
        socket.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const client = await DapClient.connect("127.0.0.1", (server.address() as AddressInfo).port);
    try {
      expect(await client.variables(4)).toEqual([{ name: "a", value: "{...}", ref: "9" }]);
      expect(await client.evaluate("1 + 2", 1)).toEqual({ value: "3" });
    } finally {
      client.close();
      server.close();
    }
  });
});
