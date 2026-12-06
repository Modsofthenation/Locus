import { parseWorkerAllowedSizes } from "./fargate.js";
import { normalizeWorkerUrl, parseWorkerFingerprint, type WorkerBackend } from "./worker.js";

const ADD_PREFIX = "locus-worker:add";

/** One-shot pairing line printed by locus-worker. Token is optional (first create only). */
export interface WorkerAddBlob {
  url: string;
  fingerprint?: string;
  token?: string;
  name?: string;
}

export function formatWorkerAddBlob(input: WorkerAddBlob): string {
  const params = new URLSearchParams();
  params.set("url", input.url);
  if (input.fingerprint) params.set("fp", input.fingerprint);
  if (input.name?.trim()) params.set("name", input.name.trim());
  if (input.token?.trim()) params.set("token", input.token.trim());
  return `${ADD_PREFIX}?${params.toString()}`;
}

export function parseWorkerAddBlob(raw: string): WorkerAddBlob | undefined {
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!trimmed) return undefined;
  if (trimmed.startsWith(ADD_PREFIX)) {
    const q = trimmed.indexOf("?");
    if (q < 0) return undefined;
    return blobFromParams(new URLSearchParams(trimmed.slice(q + 1)));
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const hostUrl = normalizeWorkerUrl(`${parsed.protocol}//${parsed.host}`);
      if (
        parsed.searchParams.has("fp") ||
        parsed.searchParams.has("token") ||
        parsed.searchParams.has("name")
      ) {
        return blobFromParams(parsed.searchParams, hostUrl);
      }
      return hostUrl ? { url: hostUrl } : undefined;
    } catch {
      return undefined;
    }
  }
  return parseWorkerAddLines(trimmed);
}

function blobFromParams(params: URLSearchParams, urlFallback?: string): WorkerAddBlob | undefined {
  const url = normalizeWorkerUrl(params.get("url") ?? urlFallback ?? "");
  if (!url) return undefined;
  const fingerprint = parseWorkerFingerprint(
    params.get("fp") ?? params.get("fingerprint") ?? undefined,
  );
  const token = params.get("token")?.trim() || undefined;
  const name = params.get("name")?.trim() || undefined;
  return { url, fingerprint, token, name };
}

function parseWorkerAddLines(raw: string): WorkerAddBlob | undefined {
  const fields: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const match = /^\s*(url|tls|fp|fingerprint|token|name)\s*[:=]\s*(.+)\s*$/i.exec(line);
    if (!match) continue;
    fields[match[1]!.toLowerCase()] = match[2]!.trim();
  }
  const url = normalizeWorkerUrl(fields.url ?? "");
  if (!url) return undefined;
  return {
    url,
    fingerprint: parseWorkerFingerprint(fields.tls ?? fields.fp ?? fields.fingerprint),
    token: fields.token || undefined,
    name: fields.name || undefined,
  };
}

/** Imports only the non-secret fields emitted by the Fargate CloudFormation stack. */
export function parseFargateWorkerImport(raw: string): Omit<WorkerBackend, "id"> | undefined {
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!input || typeof input !== "object") return undefined;
  const { schema, name, region, cluster, taskDefinition, subnet, securityGroup, allowedSizes } =
    input as Record<string, unknown>;
  if (
    schema !== "locus-fargate-worker/v1" ||
    typeof name !== "string" ||
    !name.trim() ||
    typeof region !== "string" ||
    !/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region) ||
    typeof cluster !== "string" ||
    typeof taskDefinition !== "string" ||
    typeof subnet !== "string" ||
    !/^subnet-[a-f0-9]+$/.test(subnet) ||
    typeof securityGroup !== "string" ||
    !/^sg-[a-f0-9]+$/.test(securityGroup) ||
    !Array.isArray(allowedSizes)
  ) {
    return undefined;
  }
  const clusterArn = /^arn:([a-z-]+):ecs:([^:]+):(\d{12}):cluster\/[\w-]+$/.exec(cluster);
  const taskArn = /^arn:([a-z-]+):ecs:([^:]+):(\d{12}):task-definition\/[\w-]+:\d+$/.exec(
    taskDefinition,
  );
  const sizes = parseWorkerAllowedSizes(allowedSizes);
  if (
    !clusterArn ||
    !taskArn ||
    clusterArn[2] !== region ||
    clusterArn.slice(1, 4).join(":") !== taskArn.slice(1, 4).join(":") ||
    !sizes?.length
  ) {
    return undefined;
  }
  return {
    kind: "fargate",
    name: name.trim(),
    url: "",
    region,
    cluster,
    taskDefinition,
    subnet,
    securityGroup,
    fargatePublicIp: true,
    allowedSizes: sizes,
  };
}
