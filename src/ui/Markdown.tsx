// Draws Markdown (release notes) from lib/markdown.ts's plain data: React elements only, no HTML injected.
// Links open in the system browser (https only, via the open_url command), never inside PiLight.
import { Fragment, type ReactNode } from "react";
import { parseMarkdown, type Inline } from "../lib/markdown";
import { api } from "../lib/api";

function inl(c: Inline[]): ReactNode {
  return c.map((x, i) => {
    switch (x.t) {
      case "text": return <Fragment key={i}>{x.s}</Fragment>;
      case "b": return <b key={i}>{inl(x.c)}</b>;
      case "i": return <i key={i}>{inl(x.c)}</i>;
      case "code": return <code key={i}>{x.s}</code>;
      case "link":
        return (
          <a key={i} href={x.href} title={x.href} onClick={(e) => { e.preventDefault(); if (x.href.startsWith("https://")) void api.openUrl(x.href).catch(() => {}); }}>
            {inl(x.c)}
          </a>
        );
    }
  });
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`md ${className ?? ""}`}>
      {parseMarkdown(text).map((b, i) => {
        switch (b.t) {
          case "h": return b.level <= 2 ? <h3 key={i}>{inl(b.c)}</h3> : <h4 key={i}>{inl(b.c)}</h4>;
          case "p": return <p key={i}>{inl(b.c)}</p>;
          case "ol": return <ol key={i}>{b.items.map((it, j) => <li key={j}>{inl(it)}</li>)}</ol>;
          case "ul": return <ul key={i}>{b.items.map((it, j) => <li key={j}>{inl(it)}</li>)}</ul>;
          case "hr": return <hr key={i} />;
        }
      })}
    </div>
  );
}
