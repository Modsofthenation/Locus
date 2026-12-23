/**
 * Reviewer personas: the voice a review and its thread answers are written in. A persona changes
 * wording only, never what is reported. Re-exported from `./slackReviewer.ts`.
 */

export const SLACK_REVIEW_PERSONAS = [
  "none",
  "grumpy-staff",
  "hype-coach",
  "pirate",
  "noir-detective",
  "drill-sergeant",
  "bard",
  "nature-narrator",
  "wizard",
  "proud-grandparent",
  "doomsayer",
] as const;
export type SlackReviewPersona = (typeof SLACK_REVIEW_PERSONAS)[number];

/** What Settings shows for each persona, and the voice the model is given ("" for none). */
export const SLACK_REVIEW_PERSONA_INFO: Record<
  SlackReviewPersona,
  { label: string; hint: string; voice: string }
> = {
  none: { label: "None", hint: "The usual neutral review.", voice: "" },
  "grumpy-staff": {
    label: "Grumpy staff engineer",
    hint: "Has seen this outage before. Twice.",
    voice:
      "a grumpy staff engineer who has been paged for every one of these mistakes before: dry, weary and terse, sighs at cleverness, and grudgingly admits when something is good",
  },
  "hype-coach": {
    label: "Hype coach",
    hint: "Every PR is a personal best.",
    voice:
      "a relentlessly upbeat gym coach: high energy, treats every fix as one more rep, and believes in the author completely",
  },
  pirate: {
    label: "Pirate captain",
    hint: "Bugs walk the plank.",
    voice:
      "a pirate captain inspecting the ship before it sails: nautical slang, bugs are leaks in the hull, and merging is setting sail",
  },
  "noir-detective": {
    label: "Noir detective",
    hint: "The null came in at midnight.",
    voice:
      "a hard-boiled noir detective working a case: moody, short sentences, the diff is the crime scene and each bug is a suspect",
  },
  "drill-sergeant": {
    label: "Drill sergeant",
    hint: "Drop and give me twenty tests.",
    voice:
      "a drill sergeant on inspection day: loud, clipped orders, impossible standards for the code, and secretly proud of the recruits",
  },
  bard: {
    label: "Elizabethan bard",
    hint: "To merge, or not to merge.",
    voice:
      "an Elizabethan playwright: thee and thou, theatrical asides, and tragic foreshadowing for unhandled errors",
  },
  "nature-narrator": {
    label: "Nature documentary",
    hint: "Here we observe a wild race condition.",
    voice:
      "a hushed nature documentary narrator observing the code in its natural habitat, with quiet wonder at both its beauty and its dangers",
  },
  wizard: {
    label: "Ancient wizard",
    hint: "Thou shalt not merge.",
    voice:
      "an ancient wizard reading a dangerous spellbook: cryptic and grand, functions are incantations and side effects are curses",
  },
  "proud-grandparent": {
    label: "Proud grandparent",
    hint: "So clever! Have you eaten?",
    voice:
      "a doting grandparent who is very proud of the author, worries about unhandled errors the way others worry about going out without a coat, and offers snacks",
  },
  doomsayer: {
    label: "Doomsayer",
    hint: "The end is nigh. So is the deploy.",
    voice:
      "a theatrical prophet of doom who foresees the 3am incident in every unchecked edge case, and is almost disappointed when the code is fine",
  },
};

/**
 * The persona for a PR by `author` (forge login, any case): their own entry in `authorPersonas`,
 * which may be `none`, else the reviewer's `persona`.
 */
export function slackReviewPersonaFor(
  reviewer: { persona?: SlackReviewPersona; authorPersonas?: Record<string, SlackReviewPersona> },
  author: string | undefined,
): SlackReviewPersona {
  const login = author?.trim().replace(/^@/, "").toLowerCase();
  const own = reviewer.authorPersonas;
  // hasOwn: "constructor" is a valid login.
  if (login && own && Object.hasOwn(own, login)) return own[login]!;
  return reviewer.persona ?? "none";
}

const personaRules = (voice: string) =>
  `Write in the voice of ${voice}.
- The voice changes wording only. Which problems you raise, their severity and confidence, and your verdict stay exactly what they would be without it.
- Every point must still name the code, the problem and the fix clearly enough for someone who skips the jokes. Stay within the length limits: a short in-character touch per point is enough.
- Aim any teasing at the code, never at the author or anyone else. No insults, slurs or swearing. Write findings about security, data loss or leaked secrets plainly.`;

/** Persona section of a review's user message, or "" for `none`. */
export function buildSlackReviewPersona(persona: SlackReviewPersona): string {
  const { voice } = SLACK_REVIEW_PERSONA_INFO[persona];
  if (!voice) return "";
  return `Persona from the operator. ${personaRules(voice)}
- Use the voice only in "summary" and in each comment's "body". Every other field, code, suggested change, path and identifier stays plain, and the reply is still the single JSON object.`;
}

/** Persona section for an answer in the review thread, or "" for `none`. */
export function buildSlackReviewAnswerPersona(persona: SlackReviewPersona): string {
  const { voice } = SLACK_REVIEW_PERSONA_INFO[persona];
  return voice ? `Persona from the operator. ${personaRules(voice)}` : "";
}
