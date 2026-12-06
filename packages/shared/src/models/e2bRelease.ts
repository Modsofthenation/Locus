export interface E2BReleaseTemplate {
  version: string;
  template: string;
  templateId: string;
  rate?: { hourlyUsd: number; verifiedOn: string };
}

export function e2bReleaseTemplateName(version: string): string {
  return `locus-worker-v${version.replaceAll(".", "-").toLowerCase()}`;
}

export function isE2BReleaseTemplate(name: string): boolean {
  return /^(?:[a-z0-9_-]+\/)?locus-worker-v[0-9]+-[0-9]+-[0-9]+(?:-[a-z0-9-]+)?$/.test(name);
}

export function parseE2BReleaseTemplate(
  value: unknown,
  version: string,
): E2BReleaseTemplate | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<E2BReleaseTemplate>;
  if (
    row.version !== version ||
    typeof row.template !== "string" ||
    !isE2BReleaseTemplate(row.template) ||
    row.template.split("/").at(-1) !== e2bReleaseTemplateName(version) ||
    typeof row.templateId !== "string" ||
    !/^[a-z0-9-]+$/i.test(row.templateId)
  ) {
    return null;
  }
  const verifiedOn = row.rate?.verifiedOn;
  const hourlyUsd = row.rate?.hourlyUsd;
  const rateTime = typeof verifiedOn === "string" ? Date.parse(verifiedOn) : NaN;
  const today = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const rate =
    typeof hourlyUsd === "number" &&
    Number.isFinite(hourlyUsd) &&
    hourlyUsd > 0 &&
    rateTime >= today - 30 * 86_400_000 &&
    rateTime <= today &&
    new Date(rateTime).toISOString().slice(0, 10) === verifiedOn
      ? { hourlyUsd, verifiedOn }
      : undefined;
  return { version, template: row.template, templateId: row.templateId, rate };
}
