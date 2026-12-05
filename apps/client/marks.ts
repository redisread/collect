import { TextView, type TextViewBlock, type TextViewDocument, type TextViewInline } from "nsh/base";
import type { Annotation, TextAnchor } from "./api";

export function anchorOf(annotation: Annotation): TextAnchor | null {
  try {
    const range = typeof annotation.textRange === "string" ? JSON.parse(annotation.textRange) : annotation.textRange;
    return range && typeof range.text === "string" && typeof range.start === "string" && typeof range.end === "string" ? range : null;
  } catch { return null; }
}

// NSH selection positions use UTF-16, the same offsets used by String.slice.
// Legacy XPath anchors and changed articles can be located by a unique quote.
export function locate(text: string, quote: string, offset?: number | null) {
  if (!quote) return -1;
  if (offset != null && offset >= 0 && text.slice(offset, offset + quote.length) === quote) return offset;
  const first = text.indexOf(quote);
  return first >= 0 && text.indexOf(quote, first + 1) < 0 ? first : -1;
}

// Copy joins visible paragraphs with a newline, whereas plainText joins them with a blank line.
export function selectionResolver(doc: TextViewDocument, plain: string) {
  const markerAt = new Map<number, string>();
  function indexLists(nodes: TextViewBlock[], offset: number) {
    for (const node of nodes) {
      const value = TextView.plainText({ blocks: [node] });
      const start = plain.indexOf(value, offset);
      if (start < 0) continue;
      offset = start + value.length;
      if (node.type === "list") {
        let itemOffset = start;
        node.items.forEach((item, index) => {
          const first = item.children[0];
          if (!first) return;
          const at = plain.indexOf(TextView.plainText({ blocks: [first] }), itemOffset);
          if (at < 0) return;
          const marker = item.checked != null ? (item.checked ? "☑" : "☐") :
            node.ordered ? String((node.start ?? 1) + index) + "." : "•";
          markerAt.set(at, marker + " ");
          itemOffset = indexLists(item.children, at);
        });
      } else if ("children" in node && node.children) {
        indexLists(node.children, start);
      }
    }
    return offset;
  }
  indexLists(doc.blocks, 0);
  let projection = "";
  let withMarkers = "";
  const starts: number[] = [];
  const markerStarts: number[] = [];
  for (let i = 0; i < plain.length; i++) {
    const marker = markerAt.get(i) ?? "";
    for (const char of marker) { withMarkers += char; markerStarts.push(i); }
    markerStarts.push(i);
    withMarkers += plain[i];
    starts.push(i);
    projection += plain[i];
    if (plain[i] === "\n") while (plain[i + 1] === "\n") i++;
  }
  starts.push(plain.length);
  markerStarts.push(plain.length);
  function find(quote: string, reported?: number | null) {
    const normalized = quote.replace(/\n+/g, "\n");
    if (markerAt.size) {
      const match = locate(withMarkers, normalized.replace(/([•◦▪☐☑]|\d+\.)\t/g, "$1 "), reported);
      if (match >= 0) return { start: markerStarts[match], end: markerStarts[match + normalized.length] };
    }
    const projected = locate(projection, normalized, reported);
    if (projected >= 0) return { start: starts[projected], end: starts[projected + normalized.length] };
    const exact = locate(plain, quote, reported);
    return exact < 0 ? null : { start: exact, end: exact + quote.length };
  }
  return (copied: string, reported?: number | null) => {
    const exact = find(copied, reported);
    if (exact) return exact;
    // List markers are separate selectable cells in the renderer, absent in plainText.
    const unmarked = copied.replace(/^(?:[•◦▪☐☑]|\d+\.)[ \t]/gm, "");
    return unmarked === copied ? null : find(unmarked, reported);
  };
}

export function markedDocument(doc: TextViewDocument, plain: string, annotations: Annotation[], source: string): TextViewDocument {
  const ranges = annotations.flatMap(item => {
    const anchor = anchorOf(item);
    if (!anchor) return [];
    const match = /^nsh:(.+):(\d+)$/.exec(anchor.start);
    if (match && match[1] !== source) return [];
    const start = locate(plain, anchor.text, match ? Number(match[2]) : null);
    return start < 0 ? [] : [{ start, end: start + anchor.text.length, color: /^#[0-9a-f]{6}$/i.test(item.color ?? "") ? item.color! : "#ffeb3b" }];
  });
  if (!ranges.length) return doc;
  let cursor = 0;
  function consume(value: string) {
    const at = plain.indexOf(value, cursor);
    if (at >= 0) cursor = at + value.length;
    return at;
  }
  function inlines(nodes: TextViewInline[]): TextViewInline[] {
    return nodes.flatMap((node): TextViewInline[] => {
      if ("content" in node && node.content) return [{ ...node, content: inlines(node.content) }];
      if (node.type !== "text" && node.type !== "keyboard" && node.type !== "code") {
        if (node.type === "image") consume(node.alt ?? "");
        if (node.type === "math") consume(node.tex);
        if (node.type === "break") consume("\n");
        if (node.type === "footnoteReference") consume("[" + node.index + "]");
        return [node];
      }
      const value = node.type === "code" ? node.code : node.text;
      const at = consume(value);
      const spans = ranges.filter(r => at >= 0 && r.end > at && r.start < at + value.length);
      if (!spans.length) return [node];
      const cuts = [...new Set([0, value.length, ...spans.flatMap(r => [Math.max(0, r.start - at), Math.min(value.length, r.end - at)])])].sort((a,b) => a-b);
      return cuts.slice(0,-1).map((start, index) => {
        const text = value.slice(start, cuts[index+1]);
        const part: TextViewInline = node.type === "code" ? { type: "code", code: text } : { ...node, text };
        const mark = spans.find(r => r.start <= at + start && r.end > at + start);
        if (!mark) return part;
        const channels = [1, 3, 5].map(i => parseInt(mark.color.slice(i, i + 2), 16) / 255)
          .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
        const color = luminance > 0.179 ? "#000000" : "#ffffff";
        return { type: "highlight", color: mark.color, content: [{ type: "textStyle", color, content: [part] }] };
      });
    });
  }
  function blocks(nodes: TextViewBlock[]): TextViewBlock[] {
    return nodes.map(node => {
      switch (node.type) {
        case "paragraph": case "heading": return { ...node, content: inlines(node.content) };
        case "blockquote": return { ...node, children: blocks(node.children) };
        case "list": return { ...node, items: node.items.map(item => ({ ...item, children: blocks(item.children) })) };
        case "details": return { ...node, summary: inlines(node.summary), children: blocks(node.children) };
        case "table": {
          const cells = (row: typeof node.head) => row.map(cell => ({ ...cell, content: inlines(cell.content) }));
          return { ...node, head: cells(node.head), rows: node.rows?.map(cells) };
        }
        case "codeBlock": return { ...node, content: inlines(node.content ?? [{ type: "text", text: node.code }]) };
        case "math": consume(node.tex); return node;
        default: return node;
      }
    });
  }
  return { ...doc, blocks: blocks(doc.blocks), footnotes: doc.footnotes?.map(note => ({ ...note, children: blocks(note.children) })) };
}

export function escapedHtml(text: string) {
  return "<p>" + text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>") + "</p>";
}
