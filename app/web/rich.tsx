import Markdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

/** Links open in another tab, without handing the panel's page over to them. */
const components: Components = {
  a: ({ node: _, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
};

/**
 * Claude's words, read as markdown, as Claude.ai and ChatGPT show them: GitHub's flavour (tables, lists, strikethrough)
 * and a line break where he breaks the line. react-markdown is safe by default: HTML in the text stays text, and links
 * that aren't http, https, mailto or the like lose their address.
 */
export const Rich = ({ text }: { text: string }) => (
  <div className="rich">
    <Markdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components}>
      {text}
    </Markdown>
  </div>
);
