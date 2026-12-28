import { useQuery, type QueryFunction, type UseQueryResult } from "@tanstack/react-query";
import { positionQuery, quarterbacksQuery, receiversQuery, type Player, type Receiver } from "./api";
import { addSpace } from "./perspective";
import type { ListKey } from "./positions";

/** Next Gen Stats lists both together. Someone whose position isn't known counts as a wide receiver. */
export const isTightEnd = (player: Receiver) => player.position === "TE";
// The same functions every time, so that a list is only made again when its data is new.
const wide = (rows: Receiver[]) => addSpace(rows.filter((r) => !isTightEnd(r)));
const tight = (rows: Receiver[]) => addSpace(rows.filter(isTightEnd));

const optionsOf = (key: ListKey, season: number) => {
  if (key === "qb") return quarterbacksQuery(season);
  if (key === "wr") return { ...receiversQuery(season), select: wide };
  if (key === "te") return { ...receiversQuery(season), select: tight };
  return positionQuery(key, season);
};

/** Everyone at one position in a season. `T` is what that position's rows hold. */
export function useList<T extends Player>(key: ListKey, season: number): UseQueryResult<T[]> {
  const options = optionsOf(key, season) as unknown as { queryKey: string[]; queryFn: QueryFunction<T[]>; select?: (rows: unknown) => T[] };
  return useQuery<T[], Error, T[], string[]>(options as never);
}
