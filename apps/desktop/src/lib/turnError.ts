import { isDockerDownError } from "./automations";

/** Provider/turn failures we can explain and offer a next step for. */
export type TurnErrorKind = "rate_limit" | "auth" | "network" | "context" | "budget";

export type TurnErrorInfo = {
  kind: TurnErrorKind;
  /** Short human title for the error card. */
  title: string;
  /** One line on what to do next. */
  hint: string;
};

const COPY: Record<TurnErrorKind, Omit<TurnErrorInfo, "kind">> = {
  rate_limit: {
    title: "The provider is busy or rate limiting",
    hint: "Wait a moment and retry, or switch to another model.",
  },
  auth: {
    title: "The provider rejected the API key",
    hint: "Check the key and account in provider settings.",
  },
  network: {
    title: "Couldn't reach the provider",
    hint: "Check your connection and the provider's base URL, then retry.",
  },
  context: {
    title: "The chat is too long for this model",
    hint: "Clear or fork the chat, or switch to a model with a larger context window.",
  },
  budget: {
    title: "A spend limit stopped this turn",
    hint: "Raise the limit, or switch to a cheaper or local model.",
  },
};

const RULES: Array<[TurnErrorKind, RegExp]> = [
  // Spend first: OpenAI's insufficient_quota arrives as a 429.
  [
    "budget",
    /\b(budget reached|spend cap|spending limit|spend limit|insufficient[_ ]quota|exceeded your current quota|credit balance is too low|billing (?:hard )?limit|out of credits|payment required|\b402\b)/i,
  ],
  [
    "context",
    /(context[_ ]length|context window|maximum context|prompt is too long|too many tokens|token limit|input is too long|reduce the length of the messages|max_tokens.*exceed)/i,
  ],
  [
    "auth",
    /(\b401\b|\b403\b|invalid[_ ]api[_ ]key|incorrect api key|invalid x-api-key|api key (?:is )?(?:invalid|missing|not valid)|unauthori[sz]ed|authentication[_ ]error|permission[_ ]denied|forbidden)/i,
  ],
  [
    "rate_limit",
    /(\b429\b|\b529\b|rate[_ -]?limit|too many requests|overloaded|resource[_ ]exhausted|server is busy|(?:over|at) capacity)/i,
  ],
  [
    "network",
    /(timed? ?out|timeout|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|network error|socket hang up|connection (?:refused|reset|closed|error)|getaddrinfo|bad gateway|service unavailable)/i,
  ],
];

/** Classify a failed turn's system note; null when it is not a provider error we know. */
export function classifyTurnError(text: string | undefined): TurnErrorInfo | null {
  const raw = text?.trim();
  if (!raw || raw.length > 4_000) return null;
  // Docker being down has its own plain-language notice.
  if (isDockerDownError(raw)) return null;
  for (const [kind, re] of RULES) {
    if (re.test(raw)) return { kind, ...COPY[kind] };
  }
  return null;
}

/** Only use explicit durations, never guess a provider reset time from a status code. */
export function retryDelay(raw: string) {
  const match = raw.match(
    /\b(?:retry-after:\s*|(?:try again|retry) in\s+)(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|s|minutes?|m)?(?=\s|$|[.,])/i,
  );
  if (!match) return 0;
  const unit = match[2]?.toLowerCase() ?? "s";
  const seconds =
    Number(match[1]) *
    (unit === "ms" || unit.startsWith("milli") ? 0.001 : unit.startsWith("m") ? 60 : 1);
  return seconds > 0 && seconds <= 86400 ? Math.ceil(seconds) : 0;
}
