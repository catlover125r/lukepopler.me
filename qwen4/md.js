// Minimal Markdown to DOM. Model text only ever becomes text nodes, never HTML.
function md(src, root) {
  const el = (tag, parent, text) => { const e = document.createElement(tag); if (text != null) e.textContent = text; parent.append(e); return e; };
  const inline = (s, parent) => {
    const re = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__|~~([\s\S]+?)~~|\*(?=[^\s*])([^*\n]*[^\s*])\*|(?<!\w)_(?=[^\s_])([^_\n]*[^\s_])_(?!\w)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
    let at = 0, m;
    const found = [];
    while ((m = re.exec(s))) found.push(m);
    for (m of found) {
      parent.append(s.slice(at, m.index));
      if (m[1]) el("code", parent, m[2]);
      else if (m[3] ?? m[4]) inline(m[3] ?? m[4], el("strong", parent));
      else if (m[5]) inline(m[5], el("del", parent));
      else if (m[6] ?? m[7]) inline(m[6] ?? m[7], el("em", parent));
      else { const a = el("a", parent, m[8]); a.href = m[9]; a.target = "_blank"; a.rel = "noopener noreferrer"; }
      at = m.index + m[0].length;
    }
    parent.append(s.slice(at));
  };
  const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const rule = /^\s*([-*_])(\s*\1){2,}\s*$/;
  const divider = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const cells = l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
  const lines = src.replace(/\r/g, "").split("\n");
  const tableAt = i => lines[i].includes("|") && lines[i + 1]?.includes("|") && divider.test(lines[i + 1]);
  const starts = i => /^\s*(```|#{1,6}\s|>)/.test(lines[i]) || item.test(lines[i]) || rule.test(lines[i]) || tableAt(i);
  root.textContent = "";
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    let m;
    if (!l.trim()) i++;
    else if (/^\s*```/.test(l)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      el("code", el("pre", root), code.join("\n"));
    }
    else if ((m = /^\s*(#{1,6})\s+(.*)$/.exec(l))) { inline(m[2], el("h" + Math.min(m[1].length + 1, 6), root)); i++; }
    else if (rule.test(l)) { el("hr", root); i++; }
    else if (tableAt(i)) {
      const table = el("table", el("div", root));
      table.parentNode.className = "scroll";
      const row = (line, tag) => { const tr = el("tr", table); for (const c of cells(line)) inline(c, el(tag, tr)); };
      row(l, "th");
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) row(lines[i], "td");
    }
    else if (/^\s*>/.test(l)) {
      const quote = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ""));
      md(quote.join("\n"), el("blockquote", root));
    }
    else if (item.test(l)) {
      const stack = [];
      while (i < lines.length) {
        if ((m = item.exec(lines[i]))) {
          const depth = m[1].length, ordered = /\d/.test(m[2]);
          while (stack.length && depth < stack.at(-1).depth) stack.pop();
          let top = stack.at(-1);
          if (top && depth === top.depth && ordered !== top.ordered) { stack.pop(); top = stack.at(-1); }
          if (!top || depth > top.depth) {
            const list = el(ordered ? "ol" : "ul", top ? top.li : root);
            if (ordered) list.start = parseInt(m[2], 10);
            stack.push(top = { depth, ordered, list });
          }
          top.li = el("li", top.list);
          inline(m[3], top.li);
          i++;
        } else if (/^\s+\S/.test(lines[i]) && !/^\s*(```|>)/.test(lines[i])) {
          stack.at(-1).li.append(el("br", stack.at(-1).li));
          inline(lines[i++].trim(), stack.at(-1).li);
        } else if (!lines[i].trim() && item.test(lines[i + 1] ?? "")) i++;
        else break;
      }
    }
    else {
      const p = el("p", root);
      inline(l, p);
      for (i++; i < lines.length && lines[i].trim() && !starts(i); i++) { el("br", p); inline(lines[i], p); }
    }
  }
}
if (typeof module !== "undefined") module.exports = md;
