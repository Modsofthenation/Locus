import type { Answer } from "@/lib/chatWorkspace";
export type Report = { sessionId: string; question: string; answers: Answer[] };

export function DiscussionReport({
  report,
  insert,
  close,
  compare,
}: {
  report: Report;
  insert: (value: string) => void;
  close: () => void;
  compare: (value: string) => void;
}) {
  const last = report.answers.at(-1);
  if (!last) return null;
  return (
    <details className="discussion-report">
      <summary>
        Roundtable · {report.answers.length} replies · {last.name}
      </summary>
      <p>Only added to your message when you choose a reply.</p>
      <details>
        <summary>Question</summary>
        <pre>{report.question}</pre>
      </details>
      {report.answers.map((answer, index) => (
        <details key={index} open={answer === last}>
          <summary>
            {answer.name} · Round {answer.round}
          </summary>
          <pre>{answer.text}</pre>
          <div className="chat-row">
            <button
              className="btn small"
              type="button"
              onClick={() => insert(answer.name + "\n" + answer.text)}
            >
              Add to draft
            </button>
            <button
              className="btn small"
              type="button"
              onClick={() =>
                insert(
                  "Review the following recommendations against the workspace. Address confirmed issues and verify the changes.\n\nQuoted report from " +
                    answer.name +
                    "\n" +
                    answer.text,
                )
              }
            >
              Draft fixes
            </button>
          </div>
        </details>
      ))}
      <div className="chat-row">
        {report.answers.length > 1 && (
          <button
            className="btn small"
            type="button"
            onClick={() =>
              compare(
                "Compare these quoted reports. Identify agreements, disagreements, missing evidence and a combined recommendation.\n" +
                  JSON.stringify(report.answers),
              )
            }
          >
            Compare reports
          </button>
        )}
        <button type="button" className="btn small ghost" onClick={close}>
          Dismiss report
        </button>
      </div>
    </details>
  );
}
