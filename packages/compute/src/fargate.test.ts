import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FargateComputeBackend } from "./fargate.js";
import { MockComputeBackend } from "./mock.js";
import { fargateUsdPerHour, quoteCloudSize } from "./prices.js";
import type { WorkerBackend } from "@locus/shared";

const fargate: WorkerBackend = {
  id: "f1",
  name: "Fargate",
  url: "",
  kind: "fargate",
  region: "us-east-1",
  cluster: "locus",
  taskDefinition: "locus-worker",
  accessKeyId: "AKIATEST",
  token: "secret",
  allowedSizes: ["0.25-0.5", "1-2"],
  allowedImages: ["locus/agent"],
};

const runTask = {
  tasks: [{ taskArn: "arn:aws:ecs:us-east-1:123:task/locus/abc", lastStatus: "PROVISIONING" }],
};
const describeTasks = {
  tasks: [
    {
      taskArn: "arn:aws:ecs:us-east-1:123:task/locus/abc",
      lastStatus: "RUNNING",
      attachments: [
        {
          type: "ElasticNetworkInterface",
          details: [
            { name: "privateIPv4Address", value: "10.0.0.8" },
            { name: "publicIPv4Address", value: "203.0.113.8" },
          ],
        },
      ],
    },
  ],
};
const stopTask = {
  task: {
    taskArn: "arn:aws:ecs:us-east-1:123:task/locus/abc",
    desiredStatus: "STOPPED",
    lastStatus: "STOPPED",
  },
};

function fixtureFetch(opts?: { describeBodies?: unknown[] }): typeof fetch {
  let describes = 0;
  return (async (input, init) => {
    const target = String(
      (init?.headers as Record<string, string> | undefined)?.["x-amz-target"] ?? "",
    );
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    if (target.endsWith("RunTask")) {
      expect(body.startedBy).toMatch(/^locus-[a-f0-9]{24}$/);
      expect(body.clientToken).toBe(body.startedBy);
      expect(body.overrides.cpu).toBe("256");
      expect(body.overrides.memory).toBe("512");
      expect(body.tags).toEqual(
        expect.arrayContaining([
          { key: "locus:managed", value: "true" },
          { key: "locus:session", value: "s1" },
        ]),
      );
      return new Response(JSON.stringify(runTask), { status: 200 });
    }
    if (target.endsWith("DescribeTasks")) {
      const bodies = opts?.describeBodies ?? [describeTasks];
      const row = bodies[Math.min(describes, bodies.length - 1)];
      describes += 1;
      return new Response(JSON.stringify(row), { status: 200 });
    }
    if (target.endsWith("StopTask")) {
      expect(body.task).toBe("arn:aws:ecs:us-east-1:123:task/locus/abc");
      return new Response(JSON.stringify(stopTask), { status: 200 });
    }
    return new Response(`unexpected ${target} ${input}`, { status: 500 });
  }) as typeof fetch;
}

describe("compute quote", () => {
  it("rejects an empty size allowlist", () => {
    const mock = new MockComputeBackend({ url: "https://127.0.0.1:7421", token: "tok" });
    expect(() => mock.quote({ ...fargate, allowedSizes: [] }, "0.25-0.5")).toThrow(
      /size allowlist/i,
    );
    expect(fargateUsdPerHour("0.25-0.5")).toBeCloseTo(0.25 * 0.04048 + 0.5 * 0.004445);
    expect(quoteCloudSize(fargate, "0.25-0.5", "Fargate")).toEqual({
      size: "0.25-0.5",
      usdPerHour: fargateUsdPerHour("0.25-0.5"),
    });
  });
});

describe("Fargate recorded HTTP", () => {
  const wait = async () => {};

  it("verifies the task definition and cluster without starting a task", async () => {
    const calls: string[] = [];
    const compute = new FargateComputeBackend(async (_input, init) => {
      const action = new Headers(init?.headers).get("x-amz-target")!.split(".").at(-1)!;
      calls.push(action);
      return Response.json({ taskDefinition: { containerDefinitions: [{ name: "worker" }] } });
    });
    await compute.verify(fargate);
    expect(calls).toEqual(["DescribeTaskDefinition", "ListTasks"]);
  });

  it("posts RunTask through an ECS API Gateway URL", async () => {
    const urls: string[] = [];
    const auths: string[] = [];
    const compute = new FargateComputeBackend(
      ((input, init) => {
        urls.push(String(input));
        auths.push(
          String((init?.headers as Record<string, string> | undefined)?.authorization ?? ""),
        );
        return fixtureFetch()(input, init);
      }) as typeof fetch,
      wait,
    );
    await compute.provision({
      backend: {
        ...fargate,
        ecsUrl: "https://abc.execute-api.us-east-1.amazonaws.com/prod/ecs",
      },
      sessionId: "s1",
      size: "0.25-0.5",
    });
    expect(urls[0]).toBe("https://abc.execute-api.us-east-1.amazonaws.com/prod/ecs");
    expect(auths[0]).toContain("/execute-api/");
  });

  it("stops the task through the same ECS API Gateway URL", async () => {
    const ecsUrl = "https://abc.execute-api.us-east-1.amazonaws.com/prod/ecs";
    const urls: string[] = [];
    const auths: string[] = [];
    const compute = new FargateComputeBackend(
      ((input, init) => {
        urls.push(String(input));
        auths.push(
          String((init?.headers as Record<string, string> | undefined)?.authorization ?? ""),
        );
        return fixtureFetch()(input, init);
      }) as typeof fetch,
      wait,
    );
    const handle = await compute.provision({
      backend: { ...fargate, ecsUrl },
      sessionId: "s1",
      size: "0.25-0.5",
    });
    urls.length = 0;
    auths.length = 0;
    await compute.destroy(handle.id);
    expect(urls).toEqual([ecsUrl]);
    expect(auths[0]).toContain("/execute-api/");
  });

  it("waits for a public ENI address then stops the tagged task", async () => {
    const pending = {
      tasks: [{ taskArn: "arn:aws:ecs:us-east-1:123:task/locus/abc", lastStatus: "PROVISIONING" }],
    };
    const compute = new FargateComputeBackend(
      fixtureFetch({ describeBodies: [pending, describeTasks] }),
      wait,
    );
    const handle = await compute.provision({ backend: fargate, sessionId: "s1", size: "0.25-0.5" });
    expect(handle.id).toBe("arn:aws:ecs:us-east-1:123:task/locus/abc");
    expect(handle.url).toBe("https://203.0.113.8:7421");
    expect(handle.size).toBe("0.25-0.5");
    await compute.destroy(handle.id);
    expect(compute.get(handle.id)).toBeUndefined();
    expect(await compute.listOrphans(new Set())).toEqual([]);
  });

  it("looks up the public IPv4 over EC2 for a stack-imported worker", async () => {
    const eni = "eni-0fa40520ae1234567";
    const described = {
      tasks: [
        {
          ...describeTasks.tasks[0],
          attachments: [
            {
              type: "ElasticNetworkInterface",
              details: [
                { name: "networkInterfaceId", value: eni },
                { name: "privateIPv4Address", value: "10.0.0.8" },
              ],
            },
          ],
        },
      ],
    };
    const fallback = fixtureFetch({ describeBodies: [described] });
    let lookups = 0;
    const compute = new FargateComputeBackend(
      (async (input, init) => {
        if (new URL(String(input)).hostname !== "ec2.us-east-1.amazonaws.com") {
          return fallback(input, init);
        }
        const form = new URLSearchParams(String(init?.body));
        expect(form.get("Action")).toBe("DescribeNetworkInterfaces");
        expect(form.get("NetworkInterfaceId.1")).toBe(eni);
        expect(new Headers(init?.headers).get("authorization")).toContain("/us-east-1/ec2/");
        lookups += 1;
        if (lookups === 1) {
          return new Response(
            "<Response><Errors><Error><Code>InvalidNetworkInterfaceID.NotFound</Code></Error></Errors></Response>",
            { status: 400 },
          );
        }
        return new Response(
          "<DescribeNetworkInterfacesResponse><networkInterfaceSet><item><association><publicIp>203.0.113.18</publicIp></association></item></networkInterfaceSet></DescribeNetworkInterfacesResponse>",
        );
      }) as typeof fetch,
      wait,
    );
    const handle = await compute.provision({
      backend: { ...fargate, subnet: "subnet-abc", fargatePublicIp: true },
      sessionId: "s1",
      size: "0.25-0.5",
    });
    expect(lookups).toBe(2);
    expect(handle.url).toBe("https://203.0.113.18:7421");
    await compute.destroy(handle.id);
  });

  it("persists task ARNs so a restarted control plane can StopTask orphans", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-compute-"));
    const registryPath = join(dir, "compute-tasks.json");
    const first = new FargateComputeBackend(fixtureFetch(), wait, registryPath);
    const handle = await first.provision({ backend: fargate, sessionId: "s1", size: "0.25-0.5" });
    expect(handle.id).toBe("arn:aws:ecs:us-east-1:123:task/locus/abc");
    expect(await first.listOrphans(new Set())).toEqual([
      { id: handle.id, backendId: "f1", sessionId: "s1" },
    ]);
    expect(await first.listOrphans(new Set([handle.id]))).toEqual([]);

    const stopped: string[] = [];
    const second = new FargateComputeBackend(
      ((input, init) => {
        const target = String(
          (init?.headers as Record<string, string> | undefined)?.["x-amz-target"] ?? "",
        );
        if (target.endsWith("StopTask")) {
          const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
          stopped.push(String(body.task ?? ""));
          return Promise.resolve(new Response(JSON.stringify(stopTask), { status: 200 }));
        }
        return Promise.resolve(new Response(`unexpected ${target} ${input}`, { status: 500 }));
      }) as typeof fetch,
      wait,
      registryPath,
    );
    expect(second.get(handle.id)?.url).toBe("https://203.0.113.8:7421");
    expect(second.get(handle.id)?.token).toBeTruthy();
    expect(await second.listOrphans(new Set())).toEqual([
      { id: handle.id, backendId: "f1", sessionId: "s1" },
    ]);
    await second.destroy(handle.id, fargate);
    expect(stopped).toEqual([handle.id]);
    expect(await second.listOrphans(new Set())).toEqual([]);

    const third = new FargateComputeBackend(fixtureFetch(), wait, registryPath);
    expect(await third.listOrphans(new Set())).toEqual([]);
  });

  it("persists before RunTask and recovers an accepted request whose response was lost", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-compute-intent-"));
    const registryPath = join(dir, "compute-tasks.json");
    const arn = runTask.tasks[0]!.taskArn;
    let intentId = "";
    const first = new FargateComputeBackend(
      (async (_input, init) => {
        const body = JSON.parse(String(init?.body));
        intentId = body.startedBy;
        const persisted = await readFile(registryPath, "utf8");
        expect(JSON.parse(persisted).tasks).toEqual([
          expect.objectContaining({
            id: intentId,
            backendId: "f1",
            sessionId: "s1",
            size: "0.25-0.5",
          }),
        ]);
        expect(persisted).not.toContain("secret");
        expect(await first.listOrphans(new Set())).toEqual([]);
        throw new Error("network disconnected after RunTask");
      }) as typeof fetch,
      wait,
      registryPath,
    );
    const request = { backend: fargate, sessionId: "s1", size: "0.25-0.5" };
    await expect(first.provision(request)).rejects.toThrow(/disconnected/);
    await expect(first.provision(request)).rejects.toThrow(/already has/);

    const listing = [{ taskArns: [] }, { taskArns: [arn] }];
    const restarted = new FargateComputeBackend(
      (async (input, init) => {
        const target = String((init?.headers as Record<string, string>)["x-amz-target"]);
        if (target.endsWith("ListTasks")) {
          expect(JSON.parse(String(init?.body))).toEqual({ cluster: "locus", startedBy: intentId });
          return Response.json(listing.shift());
        }
        return fixtureFetch()(input, init);
      }) as typeof fetch,
      wait,
      registryPath,
    );
    const orphan = { id: intentId, backendId: "f1", sessionId: "s1" };
    expect(await restarted.listOrphans(new Set())).toEqual([orphan]);
    await expect(restarted.destroy(intentId, fargate)).rejects.toThrow(/still unconfirmed/);
    expect(await restarted.listOrphans(new Set())).toEqual([{ ...orphan, cleanupPending: true }]);
    await restarted.destroy(intentId, fargate);
    expect(await restarted.listOrphans(new Set())).toEqual([]);
  });

  it("keeps a failed stop across restart and waits for AWS to confirm termination", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-compute-stop-"));
    const registryPath = join(dir, "compute-tasks.json");
    const arn = runTask.tasks[0]!.taskArn;
    let ready = false;
    const first = new FargateComputeBackend(
      (async (input, init) => {
        const target = String((init?.headers as Record<string, string>)["x-amz-target"]);
        if (ready && target.endsWith("StopTask")) return new Response(null, { status: 503 });
        return fixtureFetch()(input, init);
      }) as typeof fetch,
      wait,
      registryPath,
    );
    const handle = await first.provision({ backend: fargate, sessionId: "s1", size: "0.25-0.5" });
    ready = true;
    await expect(first.destroy(arn)).rejects.toThrow(/not confirmed/);
    expect(first.get(arn)).toBeUndefined();

    let stopping = true;
    const actions: string[] = [];
    const restarted = new FargateComputeBackend(
      (async (_input, init) => {
        const action = String((init?.headers as Record<string, string>)["x-amz-target"])
          .split(".")
          .at(-1)!;
        actions.push(action);
        if (action === "StopTask") {
          return Response.json({
            task: { taskArn: arn, lastStatus: "STOPPING", desiredStatus: "STOPPED" },
          });
        }
        if (action === "DescribeTasks") {
          return Response.json({
            tasks: [{ taskArn: arn, lastStatus: stopping ? "STOPPING" : "STOPPED" }],
          });
        }
        return new Response(null, { status: 500 });
      }) as typeof fetch,
      wait,
      registryPath,
    );
    expect(restarted.get(handle.id)).toBeUndefined();
    expect(await restarted.listOrphans(new Set([arn]))).toEqual([
      { id: arn, backendId: "f1", sessionId: "s1", cleanupPending: true },
    ]);
    await expect(restarted.destroy(arn, fargate)).rejects.toThrow(/not confirmed/);
    stopping = false;
    await restarted.destroy(arn, fargate);
    expect(actions).toEqual(["StopTask", "DescribeTasks", "DescribeTasks"]);
    expect(await restarted.listOrphans(new Set())).toEqual([]);
  });

  it("enforces the concurrency limit before concurrent tasks call ECS", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];
    const compute = new FargateComputeBackend(
      (async (input, init) => {
        const target = String((init?.headers as Record<string, string>)["x-amz-target"]);
        if (target.endsWith("RunTask")) {
          calls.push(target);
          await gate;
        }
        return fixtureFetch()(input, init);
      }) as typeof fetch,
      wait,
    );
    const first = compute.provision({ backend: fargate, sessionId: "s1", size: "0.25-0.5" });
    try {
      await expect(
        compute.provision({ backend: fargate, sessionId: "s2", size: "0.25-0.5" }),
      ).rejects.toThrow(/maxConcurrent/);
      expect(calls).toHaveLength(1);
    } finally {
      release();
      await first;
    }
  });

  it("fails closed when its registry cannot be read or written", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-compute-persistence-"));
    const corrupt = join(dir, "corrupt.json");
    await writeFile(corrupt, "invalid json");
    const blocked = join(dir, "blocked.json");
    const unwritable = new FargateComputeBackend(fixtureFetch(), wait, blocked);
    await mkdir(blocked);
    const request = { backend: fargate, sessionId: "s1", size: "0.25-0.5" };
    await expect(unwritable.provision(request)).rejects.toThrow(/could not persist/i);
    expect(await unwritable.listOrphans(new Set())).toEqual([]);
    await expect(
      new FargateComputeBackend(fixtureFetch(), wait, corrupt).provision(request),
    ).rejects.toThrow(/unreadable/i);
    expect(await readFile(corrupt, "utf8")).toBe("invalid json");
  });

  it("reclaims a live Fargate handle after restart instead of StopTask", async () => {
    const dir = await mkdtemp(join(tmpdir(), "locus-compute-live-"));
    const registryPath = join(dir, "compute-tasks.json");
    const first = new FargateComputeBackend(fixtureFetch(), wait, registryPath);
    const handle = await first.provision({ backend: fargate, sessionId: "s1", size: "0.25-0.5" });
    const second = new FargateComputeBackend(fixtureFetch(), wait, registryPath);
    const restored = second.get(handle.id);
    expect(restored?.url).toBe(handle.url);
    expect(restored?.token).toBe(handle.token);
    expect(await second.listOrphans(new Set([handle.id]))).toEqual([]);
  });

  it("stops the task when DescribeTasks never returns an address", async () => {
    const pending = {
      tasks: [{ taskArn: "arn:aws:ecs:us-east-1:123:task/locus/abc", lastStatus: "PROVISIONING" }],
    };
    const actions: string[] = [];
    const compute = new FargateComputeBackend(
      ((input, init) => {
        const target = String(
          (init?.headers as Record<string, string> | undefined)?.["x-amz-target"] ?? "",
        );
        actions.push(target.split(".").pop() ?? target);
        if (target.endsWith("RunTask"))
          return Promise.resolve(new Response(JSON.stringify(runTask)));
        if (target.endsWith("DescribeTasks")) {
          return Promise.resolve(new Response(JSON.stringify(pending)));
        }
        if (target.endsWith("StopTask"))
          return Promise.resolve(new Response(JSON.stringify(stopTask)));
        return Promise.resolve(new Response(`unexpected ${input}`, { status: 500 }));
      }) as typeof fetch,
      wait,
    );
    await expect(
      compute.provision({ backend: fargate, sessionId: "s1", size: "0.25-0.5" }),
    ).rejects.toThrow(/ENI address/);
    expect(actions.filter((row) => row === "StopTask")).toHaveLength(1);
    expect(compute.get("arn:aws:ecs:us-east-1:123:task/locus/abc")).toBeUndefined();
  });

  it("injects host opt-in, the minted TLS identity, and the security group", async () => {
    type RunBody = {
      overrides: { containerOverrides: { name: string; environment: unknown }[] };
      networkConfiguration: { awsvpcConfiguration: unknown };
    };
    let runBody: RunBody | undefined;
    const compute = new FargateComputeBackend(
      ((input, init) => {
        const target = String(
          (init?.headers as Record<string, string> | undefined)?.["x-amz-target"] ?? "",
        );
        if (target.endsWith("RunTask") && typeof init?.body === "string") {
          runBody = JSON.parse(init.body) as RunBody;
        }
        return fixtureFetch()(input, init);
      }) as typeof fetch,
      wait,
    );
    const tls = { cert: "CERT-PEM", key: "KEY-PEM", fingerprint: `sha256:${"a".repeat(64)}` };
    const handle = await compute.provision({
      backend: { ...fargate, subnet: "subnet-1", securityGroup: "sg-1" },
      sessionId: "s1",
      size: "0.25-0.5",
      workerTls: tls,
    });
    expect(handle.fingerprint).toBe(tls.fingerprint);
    const override = runBody?.overrides.containerOverrides[0];
    expect(override?.name).toBe("worker");
    const env = Object.fromEntries(
      (override?.environment as { name: string; value: string }[]).map((row) => [
        row.name,
        row.value,
      ]),
    );
    expect(env.LOCUS_WORKER_TOKEN).toBe(handle.token);
    expect(env.LOCUS_WORKER_ALLOW_HOST).toBe("1");
    expect(Buffer.from(env.LOCUS_WORKER_TLS_CERT_B64!, "base64").toString()).toBe("CERT-PEM");
    expect(Buffer.from(env.LOCUS_WORKER_TLS_KEY_B64!, "base64").toString()).toBe("KEY-PEM");
    expect(runBody?.networkConfiguration.awsvpcConfiguration).toEqual({
      subnets: ["subnet-1"],
      securityGroups: ["sg-1"],
      assignPublicIp: "ENABLED",
    });
  });

  it("reports why a task stopped before it got an address", async () => {
    const stopped = {
      tasks: [
        {
          taskArn: "arn:aws:ecs:us-east-1:123:task/locus/abc",
          lastStatus: "STOPPED",
          stoppedReason: "Essential container in task exited",
          containers: [{ name: "worker", reason: "CannotPullContainerError: not found" }],
        },
      ],
    };
    const compute = new FargateComputeBackend(fixtureFetch({ describeBodies: [stopped] }), wait);
    await expect(
      compute.provision({ backend: fargate, sessionId: "s1", size: "0.25-0.5" }),
    ).rejects.toThrow(/Essential container in task exited — CannotPullContainerError/);
  });

  it("surfaces RunTask failures such as missing capacity", async () => {
    const compute = new FargateComputeBackend(
      (async () =>
        new Response(
          JSON.stringify({
            tasks: [],
            failures: [{ reason: "RESOURCE:CPU", detail: "none left" }],
          }),
          { status: 200 },
        )) as typeof fetch,
    );
    await expect(
      compute.provision({ backend: fargate, sessionId: "s1", size: "0.25-0.5" }),
    ).rejects.toThrow(/RunTask failed: RESOURCE:CPU — none left/);
  });

  it("does not call AWS when the size is not allowed", async () => {
    let called = 0;
    const compute = new FargateComputeBackend((async () => {
      called += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch);
    await expect(
      compute.provision({ backend: fargate, sessionId: "s1", size: "2-4" }),
    ).rejects.toThrow(/size allowlist|4 vCPU|not on the allowlist/i);
    expect(called).toBe(0);
  });
});
