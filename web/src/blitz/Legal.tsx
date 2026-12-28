import css from "./Legal.module.css";

const Out = ({ to, children }: { to: string; children: string }) => <a href={to} target="_blank" rel="noopener noreferrer">{children}</a>;

/** The same at the end of both pages. */
const Rest = () => (
  <>
    <section>
      <h2>Age</h2>
      <p>This site is for people aged 13 and older. If you are younger, please don't use it.</p>
    </section>
    <section>
      <h2>Changes and contact</h2>
      <p>When this page changes, the new version is posted here with a new date at the top.</p>
      <p>For a question or a request, <Out to="https://github.com/moralesjs-hub/Apex-NGS/issues">open an issue on GitHub</Out>. Anyone can read it, so leave out private details.</p>
    </section>
  </>
);
const Updated = () => <p className="muted">Last updated December 28, 2026</p>;

export const Privacy = () => (
  <article className={css.legal}>
    <header>
      <h1>Privacy</h1>
      <p className="lede">There are no accounts, ads or trackers here, and this site sets no cookies. This page says what does leave your browser, and what is kept.</p>
      <Updated />
    </header>
    <section>
      <h2>What you ask the AI</h2>
      <p>These go to an AI model through <Out to="https://vercel.com/ai-gateway">Vercel AI Gateway</Out>, so please leave out personal details:</p>
      <ul>
        <li><strong>Blitz:</strong> your message, the recent part of the chat, your screenshots, your teams, your fantasy scoring and the page you are on.</li>
        <li><strong>Start/Sit questions and searches:</strong> what you type.</li>
      </ul>
      <p>We ask the gateway to use only providers that don't train their models on it. Those companies handle it under their own rules.</p>
      <p>We don't store your chats or screenshots on our side. If a question on the Start/Sit page can't be answered, we keep its text for 90 days so we can add what's missing, without anything about who asked.</p>
      <p>To look up scores, news and the like, our server asks ESPN. ESPN gets the team, player or date, and not who wants to know.</p>
    </section>
    <section>
      <h2>What stays in your browser</h2>
      <p>Your last 25 chats, your teams, your lineup, your settings and your game results are saved in this browser only. Saved chats keep the names of your screenshots but not the pictures. You can delete chats in Blitz, and clearing this site's data in your browser removes everything.</p>
      <p>A screenshot of your roster on the Lineup page is read on your device and isn't sent anywhere. That is different from a screenshot you give to Blitz.</p>
    </section>
    <section>
      <h2>Counting AI requests</h2>
      <p>AI costs money, so each visitor gets a set number of requests. To count them, we turn your internet address into a code that can't be read back and that changes every day. The counts are deleted after about a week, and we don't store the address itself.</p>
      <p>The companies that run our servers handle every request, and may keep a short log of addresses for security.</p>
      <p>If we switch on a counting service, Upstash, it gets that code to count how many messages you send to Blitz in a minute. It is set to delete each count after a minute.</p>
    </section>
    <section>
      <h2>Do not track</h2>
      <p>Your browser may send a "do not track" signal. We track nobody, so it changes nothing here.</p>
    </section>
    <section>
      <h2>Sleeper</h2>
      <p>If you bring in a team from Sleeper, your browser asks Sleeper for it directly. Your username never passes through our server. The team is then saved in your browser.</p>
    </section>
    <section>
      <h2>Start/Sit picks</h2>
      <p>We save which players were compared and which one we picked, to check later how often we were right. Nothing about you is saved with it.</p>
    </section>
    <Rest />
  </article>
);

export const Terms = () => (
  <article className={css.legal}>
    <header>
      <h1>Terms</h1>
      <p className="lede">Apex-NGS is free to use, for information and fun. By using it you agree to the points below.</p>
      <Updated />
    </header>
    <section>
      <h2>The AI can be wrong</h2>
      <p>Blitz, the reports and the other AI answers can be wrong, out of date or incomplete, even when they look figures up. Check anything that matters to you. Projections are estimates and not promises. Nothing here is betting, money, legal or medical advice.</p>
    </section>
    <section>
      <h2>Fair use</h2>
      <p>Don't overload the site, get around its limits or use it for anything illegal. Only add pictures that you may share, and none with private details. We can limit or block use that harms the site.</p>
    </section>
    <section>
      <h2>No guarantee</h2>
      <p>The site comes as it is. It can change, break or go away, and we can't promise that the figures are right.</p>
    </section>
    <section>
      <h2>Who we are not</h2>
      <p>Apex-NGS and Blitz are independent. They are not affiliated with or endorsed by ESPN, Sleeper, the NFL, or any other league or team. Names and marks belong to their owners. Football data comes from <Out to="https://github.com/nflverse/nflverse-data">nflverse</Out> under CC BY 4.0.</p>
    </section>
    <Rest />
  </article>
);
