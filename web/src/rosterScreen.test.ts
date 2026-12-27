import type { FantasyPlayer } from "./fantasy";
import { readScreen } from "./rosterScreen";

const players: FantasyPlayer[] = ([
  ["Josh Allen", "QB", "BUF"], ["Kyle Allen", "QB", "BUF"], ["Amon-Ra St. Brown", "WR", "DET"], ["Chase Brown", "RB", "CIN"], ["Mack Hollins", "WR", "BUF"],
  ["Jayden Reed", "WR", "GB"], ["Jaylen Reed", "WR", "HOU"], ["Kenneth Walker III", "RB", "KC"], ["Tyreek Hill", "WR", "MIA"], ["Jake Elliott", "WR", "PHI"],
  ["Cam Hill", "WR", "NYG"],
] as const).map(([player_name, position, team], i) => ({ player_id: String(i), player_name, position, team }));
const read = (text: string) => {
  const { found, unclear } = readScreen(text, players);
  return [found.map((p) => p.player_name), unclear.map((u) => u.options.map((p) => p.player_name))];
};

it("finds names among everything else on the screen", () => {
  expect(read("My Team 6-8\nQB @ Josh Allen Q 21.3\nBUF QB vs KC Sun 1:00 PM\nMOVE\nAmon-Ra St. Brown\nDET - WR\nChill out")).toEqual([["Josh Allen", "Amon-Ra St. Brown"], []]);
});

it("reads initials by the team below, not by the opponent", () => {
  expect(read("WR J. Reed 9.3\nWR - HOU @ GB Sun 1:00\nK. Walker III\nRB - KC vs DEN")).toEqual([["Jaylen Reed", "Kenneth Walker III"], []]);
  expect(read("J. Reed\n9.3")).toEqual([[], [["Jayden Reed", "Jaylen Reed"]]]);
  expect(read("JReed\nWR - GB")).toEqual([["Jayden Reed"], []]);
});

it("reads a first name above the last name, with the score between them", () => {
  expect(read("Chase\n12.4\nBrown\nRB · CIN")).toEqual([["Chase Brown"], []]);
});

it("forgives a letter that was read wrong", () => {
  expect(read("Tyreek Hi1l\nMIA WR\nArnon-Ra St. Brown\nDET WR")).toEqual([["Tyreek Hill", "Amon-Ra St. Brown"], []]);
});

it("doesn't take someone else for a player", () => {
  expect(read("J. Elliott\nK - PHI @ KC\nJ. Allen\nLB - HOU")).toEqual([[], []]);
  expect(read("")).toEqual([[], []]);
});

it("reads an initial as an initial, whoever is one letter away", () => {
  const others = ([["C.J. Williams", "WR", "JAX"], ["Caleb Williams", "QB", "CHI"], ["Tee Higgins", "WR", "CIN"], ["Elijah Higgins", "TE", "ARI"], ["Amon-Ra St. Brown", "WR", "DET"], ["A.J. Brown", "WR", "NE"]] as const)
    .map(([player_name, position, team], i) => ({ player_id: String(i), player_name, position, team }));
  const names = (text: string) => readScreen(text, others).found.map((p) => p.player_name);
  expect(names("C. Williams\nQB · CHI\nTE E. Higgins\nARI\nA. St. Brown\nWR · DET")).toEqual(["Caleb Williams", "Elijah Higgins", "Amon-Ra St. Brown"]);
  expect(names("C. Williams\nRB · LAR")).toEqual([]);
  expect(names("A.St. Brown\nWR DET")).toEqual(["Amon-Ra St. Brown"]);
});
