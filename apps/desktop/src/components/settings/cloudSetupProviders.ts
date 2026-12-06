import {
  DEFAULT_DOCKER_IMAGE,
  SANDBOX_WORKER_NAMES,
  parseDockerImage,
  parseFargateWorkerImport,
  parseWorkerAddBlob,
  parseWorkerFingerprint,
  sandboxWorkerKind,
  workerRunsInTask,
  type AgentRuntime,
  type SandboxWorkerKind,
  type WorkerBackend,
} from "@locus/shared";

export type CloudSetupKind = SandboxWorkerKind | "fargate" | "azure" | "gcp" | "cloud";

export const cloudSetupNames: Record<CloudSetupKind, string> = {
  ...SANDBOX_WORKER_NAMES,
  fargate: "AWS Fargate",
  azure: "Azure",
  gcp: "Google Cloud",
  cloud: "Cloud VM",
};

type SetupFieldName =
  | "token"
  | "accessKeyId"
  | "region"
  | "app"
  | "stack"
  | "tenantId"
  | "clientId"
  | "subscriptionId"
  | "resourceGroup"
  | "project"
  | "zone"
  | "instanceTemplate"
  | "fingerprint"
  | "image"
  | "pairing"
  | "hourly";

type SetupField = { name: SetupFieldName; label: string; optional?: boolean; placeholder?: string };
export type CloudSetupValues = Partial<Record<SetupFieldName, string>>;

const apiKey = { name: "token", label: "API key" } as const;
const optionalRegion = { name: "region", label: "Region", optional: true } as const;
const fingerprint = { name: "fingerprint", label: "Worker TLS fingerprint" } as const;
const guestImage = {
  name: "image",
  label: "Docker guest image",
  placeholder: DEFAULT_DOCKER_IMAGE,
} as const;

export const cloudSetupFields: Record<CloudSetupKind, SetupField[]> = {
  e2b: [{ name: "token", label: "E2B API key" }],
  daytona: [apiKey, optionalRegion],
  modal: [
    { name: "app", label: "Modal app name" },
    { name: "accessKeyId", label: "Token ID" },
    { name: "token", label: "Token secret" },
    optionalRegion,
  ],
  runloop: [apiKey],
  fargate: [
    { name: "stack", label: "CloudFormation WorkerConfig" },
    { name: "accessKeyId", label: "AWS access key ID" },
    { name: "token", label: "AWS secret access key" },
  ],
  azure: [
    { name: "tenantId", label: "Tenant ID" },
    { name: "clientId", label: "Client ID" },
    { name: "token", label: "Client secret" },
    { name: "subscriptionId", label: "Subscription ID" },
    { name: "resourceGroup", label: "Resource group" },
    { name: "region", label: "Azure region" },
    { name: "image", label: "Locus worker image" },
  ],
  gcp: [
    { name: "project", label: "Project ID" },
    { name: "zone", label: "Zone" },
    { name: "instanceTemplate", label: "Instance template" },
    { name: "token", label: "Google Cloud access token" },
    fingerprint,
    guestImage,
  ],
  cloud: [
    { name: "pairing", label: "Worker pairing line" },
    { name: "token", label: "Worker token from first start", optional: true },
    guestImage,
    { name: "hourly", label: "VM hourly rate (USD)" },
  ],
};

export const cloudProfileLabel: Record<SandboxWorkerKind, string> = {
  e2b: "Template ID",
  daytona: "Snapshot name",
  modal: "Image ID",
  runloop: "Blueprint ID",
};

export function cloudSetupRuntime(worker: WorkerBackend): AgentRuntime {
  return workerRunsInTask(worker) || worker.kind === "azure" ? "host" : "docker";
}

export function cloudSetupWorker(kind: CloudSetupKind, id: string, values: CloudSetupValues) {
  const { pairing, stack, image, hourly, app: _app, instanceTemplate, ...fields } = values;
  const worker: WorkerBackend = {
    ...fields,
    id,
    kind,
    name: cloudSetupNames[kind],
    url: "",
    maxConcurrent: 1,
    fingerprint: parseWorkerFingerprint(fields.fingerprint),
  };
  if (sandboxWorkerKind(kind)) return worker;
  if (kind === "fargate") {
    return {
      ...worker,
      ...parseFargateWorkerImport(stack ?? ""),
    };
  }
  const dockerImage = parseDockerImage(image ?? "");
  worker.allowedImages = dockerImage ? [dockerImage] : [];
  if (kind === "cloud") {
    const paired = parseWorkerAddBlob(pairing ?? "");
    worker.url = paired?.url ?? "";
    worker.name = paired?.name ?? worker.name;
    worker.fingerprint = paired?.fingerprint;
    worker.token = paired?.token ?? fields.token;
    worker.hourlyUsd = Number(hourly);
  } else {
    worker.allowedSizes = ["1-2"];
  }
  if (kind === "azure") worker.containerGroup = `locus-${id.slice(0, 8)}`;
  if (kind === "gcp" && instanceTemplate) {
    const template = instanceTemplate.trim();
    worker.instanceTemplate = template.includes("/")
      ? template
      : `projects/${worker.project?.trim()}/global/instanceTemplates/${template}`;
  }
  return worker;
}
