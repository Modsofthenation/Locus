import { isDirectConversation, type SlackConversation } from "@locus/shared";

const conversations = { all: "All", unread: "Unread", starred: "Starred", dm: "DMs" };
export type ConversationFilter = keyof typeof conversations;

export function matchesConversation(row: SlackConversation, filter: ConversationFilter) {
  switch (filter) {
    case "unread":
      return Boolean(row.unread);
    case "starred":
      return Boolean(row.starred);
    case "dm":
      return isDirectConversation(row.kind);
    case "all":
      return true;
  }
}

export function SlackFilters<T extends string>({
  labels,
  value,
  onChange,
  label,
}: {
  labels: Record<T, string>;
  value: T;
  onChange: (next: T) => void;
  label: string;
}) {
  return (
    <div className="slack-filters" role="group" aria-label={label}>
      {(Object.keys(labels) as T[]).map((key) => (
        <button type="button" key={key} aria-pressed={value === key} onClick={() => onChange(key)}>
          {labels[key]}
        </button>
      ))}
    </div>
  );
}

export function ConversationFilters(props: {
  value: ConversationFilter;
  onChange: (next: ConversationFilter) => void;
}) {
  return <SlackFilters labels={conversations} label="Filter conversations" {...props} />;
}
