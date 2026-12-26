export interface FieldProps {
  /** Yards between receiver and defender at the snap. */
  cushion: number;
  /** Yards between them when the ball arrives. */
  separation: number;
  /** Yards downfield of the target. */
  airYards: number;
  /** Separation projected against a coverage. When set, `separation` is drawn as a ghost baseline. */
  projected?: number;
  playerName: string;
}
export function Field(_props: FieldProps) { return null; }
