import { memo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { settled, tidy } from "./markdown";
import css from "./Answer.module.css";

interface Part { type: string; value?: string; children?: Part[] }
const textOf = (part: Part): string => part.value ?? part.children?.map(textOf).join("") ?? "";

/** Longer cells may take more than one line. A score, a name or a date stays on one. */
const SHORT = 24;

const COMPONENTS: Components = {
  h1: "h3", h2: "h3", h3: "h3", h4: "h4", h5: "h4", h6: "h4",
  a: ({ href, children }) => (href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a> : <>{children}</>),
  // A wide table scrolls in its own box, which the keyboard has to reach too.
  table: ({ children }) => <div className={css.scroll} role="region" aria-label="Table" tabIndex={0}><table>{children}</table></div>,
  td: ({ node, style, children }) => <td style={style} data-long={(node && textOf(node as Part).length > SHORT) || undefined}>{children}</td>,
};
const PLUGINS = [remarkGfm, tidy];
const onlyWeb = (url: string) => (/^https?:\/\//i.test(url) ? url : "");

/** An answer in Markdown. HTML in it is shown as text and pictures are left out, so it can't load anything. `coming` is for one that isn't whole. */
export const Answer = memo(({ text, coming }: { text: string; coming: boolean }) => (
  <div className={css.answer}>
    <Markdown remarkPlugins={PLUGINS} components={COMPONENTS} disallowedElements={["img"]} urlTransform={onlyWeb}>{coming ? settled(text) : text}</Markdown>
  </div>
));
