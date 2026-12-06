import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { e2bTemplateBuilder } from "@locus/compute";
import { e2bReleaseTemplateName, parseE2BReleaseTemplate } from "@locus/shared";

const version = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))
  .version as string;
const [bundle, output] = process.argv.slice(2);
const apiKey = process.env.E2B_RELEASE_API_KEY;
if (
  !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version) ||
  process.env.GITHUB_REF_NAME !== `v${version}` ||
  !bundle ||
  !output ||
  !isAbsolute(output) ||
  !apiKey
) {
  throw new Error(
    "Run with the matching release tag, E2B release API key, worker bundle, and absolute manifest output path",
  );
}
const name = e2bReleaseTemplateName(version);
const { templateId } = await e2bTemplateBuilder.build({
  name,
  apiKey,
  workerBundle: resolve(bundle),
  credentialHelper: resolve("images/agent/git-credential-locus"),
  size: "2-2",
  agentClis: true,
  onLog: console.log,
});
const published = await fetch(
  `https://api.e2b.app/v2/templates/${encodeURIComponent(templateId)}`,
  {
    method: "PATCH",
    headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ public: true }),
    signal: AbortSignal.timeout(20_000),
  },
);
if (!published.ok) throw new Error(`E2B template publish failed (HTTP ${published.status})`);
const { names } = (await published.json()) as { names: string[] };
const template =
  names.find((item) => item.includes("/") && item.endsWith(`/${name}`)) ??
  names.find((item) => item === name);
const hourlyUsd = process.env.E2B_RELEASE_HOURLY_USD;
const verifiedOn = process.env.E2B_RELEASE_RATE_VERIFIED_ON;
const manifest = parseE2BReleaseTemplate(
  {
    version,
    template,
    templateId,
    rate: hourlyUsd && verifiedOn ? { hourlyUsd: Number(hourlyUsd), verifiedOn } : undefined,
  },
  version,
);
if (!manifest) throw new Error("E2B did not return a valid release template alias");
if ((hourlyUsd || verifiedOn) && !manifest.rate) {
  console.warn("No current verified rate was supplied. Users will enter their E2B account rate.");
}
await writeFile(output, JSON.stringify(manifest, null, 2) + "\n");
console.log(`Published E2B template ${manifest.template}`);
