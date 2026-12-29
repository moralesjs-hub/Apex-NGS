export interface TourStep {
  path: string;
  /** Value of `data-tour="..."` to highlight, or null for the whole page / no highlight. */
  target: string | null;
  title: string;
  text: string;
}

/** The 17-step guided walkthrough shown once on first visit to Home after Go Long, and replayable from the page foot. */
export const TOUR_STEPS: TourStep[] = [
  {
    path: "/",
    target: null,
    title: "Welcome to Apex",
    text: "The box score tells you what happened. Apex shows you what it misses. Here is a quick look around.",
  },
  {
    path: "/",
    target: "daily-question",
    title: "One question a day",
    text: "Two players, one question. Pick who you think is really better, then see what the numbers say.",
  },
  {
    path: "/quarterbacks",
    target: "two-dots",
    title: "The two dots",
    text: "The hollow dot is the stat you know. The filled dot is what it misses. The further apart they are, the bigger the surprise.",
  },
  {
    path: "/quarterbacks",
    target: "position-nav",
    title: "Every position",
    text: "Switch between quarterbacks, receivers, defenders and more.",
  },
  {
    path: "/quarterbacks",
    target: "player-table",
    title: "Find anyone",
    text: "Tap a dot or a name to open that player. You can also filter by team.",
  },
  {
    path: "/quarterbacks",
    target: "name-box",
    title: "Search from anywhere",
    text: "Type any player or team to jump straight there.",
  },
  {
    path: "/teams",
    target: "team-panel",
    title: "Teams",
    text: "See how good each offense and defense really is, and who they play next.",
  },
  {
    path: "/this-week",
    target: "first-game",
    title: "This week",
    text: "Every game this week. Tap one to see how the teams match up and who to watch.",
  },
  {
    path: "/history",
    target: "history-chart",
    title: "History",
    text: "Is this season special? Compare any team or player with every year since 1999.",
  },
  {
    path: "/compare",
    target: "compare-pickers",
    title: "Compare",
    text: "Put two players side by side and see who has been better.",
  },
  {
    path: "/go-long",
    target: "go-long-game",
    title: "Go Long",
    text: "A new football quiz every day. Better answers throw the ball further.",
  },
  {
    path: "/simulator",
    target: "simulator-stage",
    title: "Simulator",
    text: "Watch a play in 3D. Change the throw or the coverage and see how the chance of a catch moves.",
  },
  {
    path: "/start-sit",
    target: "start-sit-pickers",
    title: "Who should I start?",
    text: "Choose the players you are stuck between, and Apex picks one and tells you why.",
  },
  {
    path: "/lineup",
    target: "lineup-roster",
    title: "Set my lineup",
    text: "Add your team by typing, from Sleeper, or with a screenshot. Apex fills in your best lineup.",
  },
  {
    path: "/blitz",
    target: "blitz-chat",
    title: "Meet Blitz",
    text: "Ask Blitz anything about football. It looks up the facts before it answers.",
  },
  {
    path: "/quarterbacks",
    target: "ask-blitz",
    title: "Ask as you go",
    text: "See this button? Tap it and Blitz explains what you are looking at.",
  },
  {
    path: "/",
    target: null,
    title: "You're all set",
    text: "Start with today's question. You can take this tour again from the bottom of any page except Blitz.",
  },
];
