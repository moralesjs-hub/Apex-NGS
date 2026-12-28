import { type FormEvent, useEffect, useRef, useState } from "react";
import type { ApiError } from "../api";
import type { Answer, FantasyStatus, Pick, PickPlayer, SourceTable } from "../fantasy";
import css from "./StartSit.module.css";

const MAX_LENGTH = 300;

/** Waiting for an answer while `answer` and `error` are both missing. */
export interface Exchange { id: number; question: string; answer?: Answer; error?: ApiError }

const GROUPS: Record<string, string> = { QB: "quarterbacks", RB: "running backs", WR: "wide receivers", TE: "tight ends" };

export function suggestQuestions(pick: Pick): string[] {
  const byId = (id: string | null) => pick.players.find((p) => p.player_id === id);
  const first = byId(pick.pick) ?? pick.players[0];
  const second = byId(pick.runner_up) ?? first;
  const matchup = (p: PickPlayer | undefined) =>
    p?.opponent && `How many points does ${p.opponent} allow to ${GROUPS[p.position] ?? "this position"}?`;
  return [
    first && `How has ${first.player_name} done in the last 5 games?`,
    matchup(first) ?? matchup(second),
    second && `Is ${second.player_name}'s role growing or shrinking?`,
  ].filter((q): q is string => !!q);
}

interface Props {
  pick: Pick;
  thread: Exchange[];
  questions: FantasyStatus["questions"] | undefined;
  /** What the API said when it refused a question today. */
  limitMessage: string | null;
  /** `retried` is the failed exchange this one takes the place of. */
  onAsk: (question: string, retried?: number) => void;
}

export function StartSitAsk({ pick, thread, questions, limitMessage, onAsk }: Props) {
  const [text, setText] = useState("");
  const newest = useRef<HTMLLIElement>(null);
  const waiting = thread.some((e) => !e.answer && !e.error);
  const asked = useRef(false);
  const last = thread.at(-1);

  // Moves to the new question, which also puts a phone's keyboard away. The answer then appears in view.
  useEffect(() => {
    if (asked.current) newest.current?.querySelector<HTMLElement>("h3")?.focus();
    asked.current = false;
  }, [last?.id]);
  const settled = last && (last.answer ?? last.error);
  useEffect(() => {
    if (settled && newest.current?.contains(document.activeElement)) newest.current.scrollIntoView?.({ block: "nearest" });
  }, [settled]);

  const send = (question: string, retried?: number) => {
    if (!question.trim() || waiting) return;
    asked.current = true;
    onAsk(question.trim(), retried);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (waiting) return;
    send(text);
    setText("");
  };

  if (questions && !questions.enabled) {
    return (
      <section className={`panel ${css.ask}`} aria-labelledby="ask-title">
        <h2 id="ask-title">Ask about this pick</h2>
        <p className="muted">AI questions aren't set up on this site. Picks still work.</p>
      </section>
    );
  }

  const spent = limitMessage ?? (questions?.left === 0 ? `You've used today's ${questions.limit} questions. Picks still work, and you can ask again tomorrow.` : null);
  const suggestions = suggestQuestions(pick).filter((q) => !thread.some((e) => e.question === q));
  const room = MAX_LENGTH - text.length;

  return (
    <section className={`panel ${css.ask}`} aria-labelledby="ask-title">
      <div className={css.askHead}>
        <h2 id="ask-title">Ask about this pick</h2>
        {questions && !spent && <p className={`muted ${css.fine}`}>{questions.left} of {questions.limit} left today</p>}
      </div>
      {thread.length > 0 && (
        <ol className={css.thread}>
          {thread.map((e) => (
            <li key={e.id} ref={e === last ? newest : undefined}>
              <h3 tabIndex={-1}>{e.question}</h3>
              <Reply exchange={e} onRepeat={spent || waiting ? undefined : () => send(e.question, e.id)} />
            </li>
          ))}
        </ol>
      )}
      {spent ? (
        <p className={css.spent}>{spent}</p>
      ) : (
        <>
          {suggestions.length > 0 && (
            <div className={css.suggestions} role="group" aria-label="Suggested questions">
              {suggestions.map((q) => (
                <button key={q} type="button" className="button" aria-disabled={waiting} onClick={() => send(q)}>{q}</button>
              ))}
            </div>
          )}
          <form className={css.askForm} onSubmit={submit}>
            <input
              className="input"
              aria-label="Your question"
              aria-describedby="ask-privacy"
              placeholder={thread.length > 0 ? "Ask a follow-up" : "Ask your own question"}
              autoComplete="off"
              enterKeyHint="send"
              maxLength={MAX_LENGTH}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <button type="submit" className="button primary" aria-disabled={waiting || !text.trim()}>Ask</button>
          </form>
          {room <= 60 && <p className={`muted ${css.fine}`} role="status">{room} characters left</p>}
          <p id="ask-privacy" className={`muted ${css.fine}`}>
            Questions go to an AI model through Vercel AI Gateway, so leave out personal details. If we can't answer one, we keep its
            text for 90 days so we can add what's missing.
          </p>
        </>
      )}
    </section>
  );
}

function failure(error: ApiError) {
  if (error.status === 0) return "No answer came back. The question may still have counted towards today's limit.";
  // The reason stands where the question box was.
  if (error.status === 429) return "This question wasn't answered.";
  return error.message;
}

function Reply({ exchange: { answer, error }, onRepeat }: { exchange: Exchange; onRepeat?: () => void }) {
  const text = answer ? (answer.kind === "answer" ? answer.answer : answer.message) : null;
  return (
    <>
      <div role="status" aria-busy={!answer && !error}>
        {answer ? (
          <>
            <p className={css.answer}>{text ?? "There is no answer to that in the data."}</p>
            {/* The numbers are the answer here, so they are not tucked away. */}
            {answer.kind === "numbers" && answer.sources.map((table, i) => <Source key={i} table={table} />)}
          </>
        ) : error ? (
          <p className={css.failed}>{failure(error)}</p>
        ) : (
          <p className="muted">Looking up the numbers. This can take up to a minute.</p>
        )}
      </div>
      {error && error.status !== 429 && onRepeat && <button type="button" className="button" onClick={onRepeat}>Ask again</button>}
      {answer && answer.kind !== "numbers" && answer.sources.length > 0 && (
        <details className={css.sources}>
          <summary>Where this comes from</summary>
          {answer.sources.map((table, i) => <Source key={i} table={table} />)}
        </details>
      )}
    </>
  );
}

function Source({ table }: { table: SourceTable }) {
  return (
    <figure className={css.source}>
      <figcaption>{table.title}</figcaption>
      <div className={css.scroll} role="region" aria-label={table.title} tabIndex={0}>
        <table>
          <thead><tr>{table.columns.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
          <tbody>
            {table.rows.map((row, r) => (
              <tr key={r}>{row.map((value, c) => <td key={c} data-number={typeof value === "number" || undefined}>{value ?? "None"}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.note && <p className={`muted ${css.fine}`}>{table.note}</p>}
    </figure>
  );
}
