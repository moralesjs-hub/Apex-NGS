import { estimatedSeparation } from "./model";
import { simulate } from "./motion";
import type { Play, Pose, Simulation, Spot } from "./types";

const UNKNOWN: Play["result"] = { complete: false, yards: 0, touchdown: false, intercepted: false, interceptor: null, returned: false, before: 0, swing: 0 };
const LINE = new Set(["DE", "DT", "NT", "DL"]);
const gap = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u); };
const turn = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
const between = (a: Pose, b: Pose, t: number): Pose => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), heading: a.heading + turn(a.heading, b.heading) * t, speed: mix(a.speed, b.speed, t) });

/** The play up to the throw as if nobody knew how it ended, and one that goes on from there to what really happened. */
export function guessing(play: Play): { asked: Play; question: Simulation; answer: Simulation } {
  const space = estimatedSeparation(play, play.setup);
  const asked = { ...play, result: UNKNOWN };
  const [blind, real] = [simulate(asked, play.setup, space), simulate(play, play.setup, space)];
  const [here, there] = [blind.at(blind.release).defenders, real.at(real.release).defenders];
  // Whoever intercepts it may have another man's job in the real one. So everyone starts in the place from which he has the shortest way.
  const place = play.defenders.map((_, i) => i);
  const far = (man: number, at: number) => gap(there[man]!, here[at]!) ** 2 + (LINE.has(play.defenders[man]!.pos) === LINE.has(play.defenders[at]!.pos) ? 0 : 1e4);
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < place.length; i++) for (let j = i + 1; j < place.length; j++) {
      const [a, b] = [place[i]!, place[j]!];
      if (far(i, b) + far(j, a) + 1e-9 < far(i, a) + far(j, b)) { [place[i], place[j]] = [b, a]; again = true; }
    }
  }
  const question: Simulation = {
    ...blind, end: blind.release, rushing: blind.rushing.map((at) => place.indexOf(at)), nearest: place.indexOf(blind.nearest),
    at: (time) => { const frame = blind.at(time); return { ...frame, defenders: place.map((at) => frame.defenders[at]!) }; },
  };
  const flight = (time: number) => (time - real.release) / (real.arrival - real.release);
  const answer: Simulation = {
    ...real,
    at: (time) => {
      if (time <= real.release) return question.at(time);
      if (time >= real.arrival) return real.at(time);
      const share = ease(flight(time));
      const [a, b] = [question.at(blind.release + flight(time) * (blind.arrival - blind.release)), real.at(time)];
      return {
        attackers: a.attackers.map((man, i) => between(man, b.attackers[i]!, share)), defenders: a.defenders.map((man, i) => between(man, b.defenders[i]!, share)),
        ball: { x: mix(a.ball.x, b.ball.x, share), y: mix(a.ball.y, b.ball.y, share), height: mix(a.ball.height, b.ball.height, share) },
      };
    },
  };
  return { asked, question, answer };
}
