import { type FormEvent, useContext, useState } from "react";
import { BlitzContext } from "../blitz/state";
import { SCORINGS, type Pick, type PickPlayer } from "../fantasy";
import css from "./StartSit.module.css";

const MAX_LENGTH = 300;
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

/** Blitz can't see the page, so the question says what it is about. */
export function inFull(question: string, pick: Pick): string {
  const names = pick.players.map((p) => p.player_name).join(" or ");
  const scoring = SCORINGS.find((s) => s.value === pick.scoring)!.label;
  return `${question} (Start or sit: ${names}, week ${pick.week}, ${scoring})`;
}

/** Questions about the pick go to Blitz, which opens beside it. */
export function StartSitAsk({ pick }: { pick: Pick }) {
  const blitz = useContext(BlitzContext);
  const [text, setText] = useState("");
  if (!blitz) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    blitz.ask(inFull(text.trim(), pick));
    setText("");
  };
  return (
    <section className={`panel ${css.ask}`} aria-labelledby="ask-title">
      <h2 id="ask-title">Ask Blitz about this pick</h2>
      <div className={css.suggestions} role="group" aria-label="Suggested questions">
        {suggestQuestions(pick).map((q) => <button key={q} type="button" className="button" onClick={() => blitz.ask(inFull(q, pick))}>{q}</button>)}
      </div>
      <form className={css.askForm} onSubmit={submit}>
        <input
          className="input" aria-label="Your question" placeholder="Ask your own question" autoComplete="off" enterKeyHint="send"
          maxLength={MAX_LENGTH} value={text} onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="button primary" aria-disabled={!text.trim()}>Ask</button>
      </form>
    </section>
  );
}
