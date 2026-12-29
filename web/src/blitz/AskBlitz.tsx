import { Zap } from "lucide-react";
import { type ReactNode, useContext } from "react";
import { BlitzContext } from "./state";

interface Props { question: string; children: ReactNode }

/** Hands Blitz a question about what is on screen. Every AI answer on the site comes from Blitz. */
export function AskBlitz({ question, children }: Props) {
  const blitz = useContext(BlitzContext);
  // Not there during a game.
  if (!blitz || blitz.off) return null;
  return (
    <button type="button" className="button" data-tour="ask-blitz" aria-haspopup="dialog" onClick={() => blitz.ask(question)}>
      <Zap size={18} strokeWidth={1.75} color="var(--accent)" aria-hidden="true" />{children}
    </button>
  );
}
