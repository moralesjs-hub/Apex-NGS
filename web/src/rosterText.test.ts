import { expect, it } from "vitest";
import type { FantasyPlayer } from "./fantasy";
import { readPasted } from "./rosterText";
import { TEAM_ALIASES } from "./teams";

const players: FantasyPlayer[] = [
  ["chase", "Ja'Marr Chase", "WR", "CIN"], ["stb", "Amon-Ra St. Brown", "WR", "DET"], ["aj", "A.J. Brown", "WR", "NE"],
  ["mhj", "Marvin Harrison Jr.", "WR", "HOU"], ["allen", "Josh Allen", "QB", "BUF"], ["aw1", "Antonio Williams", "RB", "BUF"],
  ["aw2", "Antonio Williams", "WR", "WAS"], ["ky", "Kyren Williams", "RB", "LA"], ["kc", "KC Concepcion", "WR", "CLE"],
  ["ds", "DeVonta Smith", "WR", "PHI"], ["kw", "Kenneth Walker III", "RB", "KC"],
  ["jm", "Jakobi Meyers", "WR", "JAX"], ["gk", "George Kittle", "TE", "SF"],
].map(([player_id, player_name, position, team]) => ({ player_id, player_name, position, team }) as FantasyPlayer);
const read = (text: string) => {
  const { found, read: readAs, unclear, missing, uncovered } = readPasted(text, players);
  return {
    found: found.map((p) => p.player_id), read: readAs.map((i) => i.player.player_id),
    unclear: unclear.map((u) => [u.text, ...u.options.map((p) => p.player_id)]), missing, uncovered,
  };
};
const nothing = { found: [], read: [], unclear: [], missing: [], uncovered: [] };

it.each([
  ["ja'marr chase", "chase"], ["JaMarr Chase CIN - WR", "chase"], ["WR1 Ja’Marr Chase (CIN) Q", "chase"], ["W/R/T: Ja'Marr Chase", "chase"],
  ["BN  Amon Ra St Brown, DET, WR", "stb"], ["1. AJ Brown WR NE @ BUF", "aj"], ["Marvin Harrison", "mhj"], ["marvin harrison, jr.", "mhj"],
  ["Marvin Harrison Jr. HOU WR", "mhj"], ["KC Concepcion", "kc"], ["QB\tJosh Allen\tBUF\tSun 1:00 pm", "allen"], ["Antonio Williams WR", "aw2"],
  ["Josh Allen vs JAX", "allen"], ["Josh Allen, QB, BUF, @ JAX", "allen"], ["Antonio Williams WAS @ BUF", "aw2"], ["Josh Allen BUF JAX", "allen"],
])("reads %s", (text, id) => {
  expect(read(text)).toEqual({ ...nothing, found: [id] });
});

it("takes names on lines or between commas, and each player once", () => {
  expect(read("Josh Allen, Ja'Marr Chase\nA.J. Brown;josh allen\n\nQB\nBUF").found).toEqual(["allen", "chase", "aj"]);
});

it("asks instead of guessing", () => {
  expect(read("Antonio Williams")).toEqual({ ...nothing, unclear: [["Antonio Williams", "aw1", "aw2"]] });
  expect(read("K. Williams")).toEqual({ ...nothing, unclear: [["K. Williams", "ky"]] });
  expect(read("D. Smith")).toEqual({ ...nothing, unclear: [["D. Smith", "ds"]] });
  expect(read("Harrison")).toEqual({ ...nothing, unclear: [["Harrison", "mhj"]] });
  expect(read("J. Chase BUF")).toEqual({ ...nothing, unclear: [["J. Chase BUF", "chase"]] });
  expect(read("Josh Allen WR CIN")).toEqual({ ...nothing, unclear: [["Josh Allen WR CIN", "allen"]] });
});

it.each([
  ["TE George Kittel SF", "gk"], ["George Kittel", "gk"], ["Josh Alen", "allen"], ["Josh Alln BUF", "allen"], ["Kyren Willaims RB LAR", "ky"],
  ["Amon-Ra St. Bron", "stb"], ["Gerge Kitle SF", "gk"], ["G. Kittel SF", "gk"], ["Concepcoin", "kc"], ["Kenneth Wlaker III", "kw"],
])("asks about the nearest name for %s", (text, id) => {
  expect(read(text)).toEqual({ ...nothing, unclear: [[text, id]] });
});

it("suggests nobody for a name that is only a little like one in the list", () => {
  // Another position, another team, another first name, or too many letters.
  const others = ["George Kittel QB", "Josh Allard BUF", "George Kitten KC", "Greg Kittel", "G. Kittel", "Josh Adams", "DeVonta Swift", "Kittel", "Jake Moody SF"];
  expect(read(others.join("\n"))).toEqual({ ...nothing, missing: others });
});

it("knows the codes that other sites use for teams", () => {
  expect(TEAM_ALIASES).toMatchObject({ jac: "JAX", lar: "LA", stl: "LA", wsh: "WAS", oak: "LV", lvr: "LV", sd: "LAC", gnb: "GB", kan: "KC", nwe: "NE", nor: "NO", sfo: "SF", tam: "TB", arz: "ARI", blt: "BAL", clv: "CLE", hst: "HOU" });
  // One is a team of its own, and the other two teams share.
  expect(TEAM_ALIASES).not.toHaveProperty("la");
  expect(TEAM_ALIASES).not.toHaveProperty("ny");
});

it("reads an initial with the right team, and says so", () => {
  expect(read("J. Chase CIN - WR")).toEqual({ ...nothing, found: ["chase"], read: ["chase"] });
});

it("doesn't take an initial before a suffix for a kicker's spot", () => {
  expect(read("K. Walker III")).toEqual({ ...nothing, unclear: [["K. Walker III", "kw"]] });
  expect(read("K. Walker III KC RB")).toEqual({ ...nothing, found: ["kw"], read: ["kw"] });
});

it("adds someone written with another team or position, and says so", () => {
  expect(read("Josh Allen JAX\nDeVonta Smith, BUF")).toEqual({ ...nothing, found: ["allen", "ds"], read: ["allen", "ds"] });
  expect(read("Josh Allen CIN")).toEqual({ ...nothing, found: ["allen"], read: ["allen"] });
  expect(read("RB Josh Allen")).toEqual({ ...nothing, found: ["allen"], read: ["allen"] });
});

it("names what it can't use", () => {
  expect(read("Nobody Here\nK Justin Tucker BAL\nRavens D/ST\nBUF DEF")).toEqual({
    ...nothing, missing: ["Nobody Here"], uncovered: ["K Justin Tucker BAL", "Ravens D/ST", "BUF DEF"],
  });
  expect(read(" \n,,")).toEqual(nothing);
});

it("knows a double first name by its initial, and a K that isn't a kicker", () => {
  expect(read("A. St. Brown WR DET").found).toEqual(["stb"]);
  expect(read("K. Walker III RB KC").found).toEqual(["kw"]);
});

it("passes over buttons, column titles and injuries", () => {
  expect(read("MOVE\nPlayer Note\nPROJ\n12th\n(Empty)\nJosh Allen (knee) Questionable\nDeVonta Smith 14.5 pts\nKyren Williams RB LA Sun 1:00PM"))
    .toEqual({ ...nothing, found: ["allen", "ds", "ky"] });
});

it("reads the position and team below a name", () => {
  expect(read("J. Allen\nQB - BUF\nJosh Allen\nQB\nDeVonta Smith")).toEqual({ ...nothing, found: ["allen", "ds"], read: ["allen"] });
});

it("doesn't join a position and an initial into a first name", () => {
  const tee = [["Tee Higgins", "WR", "CIN"], ["Elijah Higgins", "TE", "ARI"]].map(([player_name, position, team]) => ({ player_id: player_name, player_name, position, team }) as FantasyPlayer);
  expect(readPasted("TE E. Higgins ARI", tee).found.map((p) => p.player_id)).toEqual(["Elijah Higgins"]);
});
