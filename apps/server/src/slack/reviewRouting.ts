import {
  slackAccuracyWatchSignature,
  slackReviewPullKey,
  summarizeSlackShadows,
  type SlackReviewer,
  type SlackShadowRecord,
  type ParsedPullUrl,
} from "@locus/shared";

// Restrict automatic routing to a model-only experiment on the same provider.
// Never replace a request, a per-repo choice or an explicit model route.
export function validatedRoute(
  reviewer: SlackReviewer,
  records: SlackShadowRecord[] = [],
  pr: ParsedPullUrl,
  now: number,
) {
  if (
    !reviewer.model ||
    !reviewer.providerId ||
    reviewer.modelRoutes.length ||
    reviewer.repoOverrides.length
  )
    return;
  const repo = slackReviewPullKey(pr).split("#")[0];
  const version = slackAccuracyWatchSignature(reviewer);
  for (const candidate of reviewer.shadows) {
    const model = candidate.override.model;
    if (
      !model ||
      model === reviewer.model ||
      Object.keys(candidate.override).some((k) => k !== "model")
    )
      continue;
    const seen = new Set<string>();
    const pairs = [...records].reverse().filter((r) => {
      const side = r.shadows[candidate.id];
      if (
        r.version !== version ||
        r.pr.split("#")[0] !== repo ||
        r.live.model !== reviewer.model ||
        side?.model !== model ||
        r.live.status !== "done" ||
        side.status !== "done" ||
        r.live.usd === undefined ||
        side.usd === undefined ||
        seen.has(r.pr)
      )
        return false;
      seen.add(r.pr);
      return true;
    });
    const result = summarizeSlackShadows(pairs, [candidate], { now, days: 30 }).shadows.find(
      (s) => s.shadowId === candidate.id,
    );
    if (!result || result.ran < 10) continue;
    const { live, shadow } = result;
    if (
      live.humanComments < 10 ||
      live.recall === undefined ||
      shadow.recall === undefined ||
      shadow.recall < live.recall ||
      shadow.falsePositives > live.falsePositives ||
      shadow.fixed < live.fixed ||
      !live.usd ||
      shadow.usd === undefined ||
      shadow.usd > live.usd * 0.9
    )
      continue;
    return { model, sample: result.ran, recall: shadow.recall, saving: 1 - shadow.usd / live.usd };
  }
}
