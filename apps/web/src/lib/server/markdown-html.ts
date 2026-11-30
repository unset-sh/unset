// Public markdown as HTML. Bun.markdown.render is the parser (https://bun.com/docs/runtime/markdown, unstable).
// Raw HTML is dropped. Text is escaped. A link is kept only for http and https. A picture is its alt text:
// the library file is not fetched on this page. A markdown heading is one level down, so the profile name stays the h1.

const OPTIONS = { noHtmlBlocks: true, noHtmlSpans: true, tagFilter: true } as const;

const escape = (value: string): string =>
  value.replace(/[&<>"]/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return char;
    }
  });

/** An absolute http(s) URL, escaped for an attribute. Anything else is not a link. */
function httpHref(href: string): string | undefined {
  if (href.trim() !== href) return undefined;
  try {
    const url = new URL(href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return escape(url.href);
  } catch {
    return undefined;
  }
}

const languageOf = (language: string | undefined): string | undefined =>
  language !== undefined && /^[A-Za-z0-9_+-]+$/.test(language) ? language : undefined;

/** The document as HTML a public page can insert. The input is untrusted markdown. */
export function renderPublicMarkdown(text: string): string {
  return Bun.markdown.render(
    text,
    {
      text: escape,
      html: () => "",
      heading: (children, { level }) => {
        const shown = Math.min(level + 1, 6);
        return `<h${shown} class="text-base font-medium">${children}</h${shown}>`;
      },
      paragraph: (children) => `<p>${children}</p>`,
      strong: (children) => `<strong>${children}</strong>`,
      emphasis: (children) => `<em>${children}</em>`,
      strikethrough: (children) => `<del>${children}</del>`,
      link: (children, { href }) => {
        const safe = httpHref(href);
        return safe === undefined ? children : `<a href="${safe}">${children}</a>`;
      },
      image: (children) => children,
      codespan: (children) => `<code>${children}</code>`,
      code: (children, meta) => {
        const language = languageOf(meta?.language);
        const className = language === undefined ? "" : ` class="language-${language}"`;
        return `<pre class="overflow-x-auto rounded-md bg-muted p-3"><code${className}>${children}</code></pre>`;
      },
      blockquote: (children) => `<blockquote class="border-s border-border ps-3">${children}</blockquote>`,
      list: (children, { ordered }) => (ordered ? `<ol>${children}</ol>` : `<ul>${children}</ul>`),
      listItem: (children, { checked }) => {
        const mark = checked === true ? "☑ " : checked === false ? "☐ " : "";
        return `<li>${mark}${children}</li>`;
      },
      hr: () => "<hr>",
      table: (children) => `<table>${children}</table>`,
      thead: (children) => `<thead>${children}</thead>`,
      tbody: (children) => `<tbody>${children}</tbody>`,
      tr: (children) => `<tr>${children}</tr>`,
      th: (children) => `<th>${children}</th>`,
      td: (children) => `<td>${children}</td>`,
    },
    OPTIONS,
  );
}
