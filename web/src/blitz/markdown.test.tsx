import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Answer } from "./Answer";
import { settled } from "./markdown";

afterEach(cleanup);
const shown = (text: string, coming = false) => render(<Answer text={text} coming={coming} />).container;

const ANSWER = `Here's **the *latest* one**, with \`code\` and [a link](https://example.com/a):

## Scores

| Game | Score |
|:---|---|
| Lions @ **Bears** | 20-17 |
| Jets @ Bills | 9–20 |

1. **Lions** won
- *Bears* lost, 3 * 4

Done.`;

it("never shows raw marks or half a table while an answer comes in", () => {
  for (let end = 1; end <= ANSWER.length; end++) {
    const box = shown(ANSWER.slice(0, end), true);
    const text = box.textContent!.replace("3 * 4", "").replace("3 *", "");
    expect(text, JSON.stringify(ANSWER.slice(0, end))).not.toMatch(/[*`|[\]#]|\]\(|---/);
    for (const row of box.querySelectorAll("tr")) expect(row.children).toHaveLength(2);
    cleanup();
  }
  expect(settled(`${ANSWER}\n`)).toContain("Done.");
});

it("leaves the inside of a code block alone", () => {
  expect(settled("```\nlet a = **")).toBe("```\nlet a = **");
});

it("shows HTML as text and leaves pictures out", () => {
  const box = shown('<img src=x onerror=alert(1)> <b>hi</b>\n\n<script>alert(1)</script>\n\n![a](https://example.com/a.png)\n\n| A |\n|---|\n| one<br>two |');
  expect(box.querySelector("img, script, b")).toBeNull();
  expect(box.textContent).toContain("<b>hi</b>");
  expect(box.querySelector("td")!.textContent).toBe("one, two");
});

it("links only to web addresses, in a new tab", () => {
  const box = shown("[a](https://example.com) [b](javascript:alert(1)) [c](/status) [d](data:text/html,x)");
  const links = [...box.querySelectorAll("a")];
  expect(links.map((a) => a.textContent)).toEqual(["a"]);
  expect(links[0]!.rel).toBe("noopener noreferrer nofollow");
  expect(box.textContent).toBe("a b c d");
});

it("keeps a score on one line, and dates and seasons as they are", () => {
  expect(shown("Lions 20-17, on 2026-12-28, in 2025-26, call 1-800-555-1234, `3-4`").textContent)
    .toBe("Lions 20\u2060–\u206017, on 2026-12-28, in 2025-26, call 1-800-555-1234, 3-4");
  cleanup();
  expect(shown("Lions 20 - 17, Jets 9 – 20, final - 20-17").textContent).toBe("Lions 20\u2060–\u206017, Jets 9\u2060–\u206020, final - 20\u2060–\u206017");
  cleanup();
  const kept = "2025 - 26, 2024 - 2025, 12/28 - 1/3, 10 - 4 - 1, 1 - 800 - 555 - 1234, 2026 - 12 - 28";
  expect(shown(kept).textContent).toBe(kept);
  const cells = shown(`| A | B |\n|---|---|\n| 20–17 | ${"long words ".repeat(5)} |`).querySelectorAll("td");
  expect([...cells].map((cell) => cell.hasAttribute("data-long"))).toEqual([false, true]);
});
