/* =========================================================
   Small, safe Markdown renderer + Python highlighter for PyLumo.
   All text is HTML-escaped before any markup is added, so model
   output can never inject HTML or scripts.
   ========================================================= */
(function (global) {
  "use strict";

  const escapeHtml = s => s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  // ---------------------------------------------------------
  // Python syntax highlighting
  // ---------------------------------------------------------

  const KEYWORDS = new Set(("False None True and as assert async await break class continue def del elif else " +
    "except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case").split(" "));
  const BUILTINS = new Set(("abs all any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex " +
    "delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals hasattr hash help hex id " +
    "input int isinstance issubclass iter len list locals map max memoryview min next object oct open ord pow print " +
    "property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip self cls " +
    "Exception ValueError TypeError KeyError IndexError AttributeError NameError ZeroDivisionError RuntimeError " +
    "StopIteration ImportError FileNotFoundError OSError NotImplementedError").split(" "));

  const PY_TOKEN = new RegExp([
    /(#[^\n]*)/.source,                                                          // 1 comment
    /((?:[rRbBuUfF]{1,2})?(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?))/.source, // 2 string
    /(@[A-Za-z_][\w.]*)/.source,                                                 // 3 decorator
    /(\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*\.?[\d_]*(?:[eE][+-]?\d+)?j?|\.\d[\d_]*(?:[eE][+-]?\d+)?j?)\b)/.source, // 4 number
    /([A-Za-z_][A-Za-z0-9_]*)/.source,                                           // 5 identifier
  ].join("|"), "g");

  function highlightPython(code) {
    let out = "", last = 0, prev = "";
    PY_TOKEN.lastIndex = 0;
    for (let m; (m = PY_TOKEN.exec(code));) {
      out += escapeHtml(code.slice(last, m.index));
      const [tok, comment, string, deco, num, ident] = m;
      let cls = null;
      if (comment) cls = "c";
      else if (string) cls = "s";
      else if (deco) cls = "d";
      else if (num) cls = "n";
      else if (ident) {
        if (KEYWORDS.has(ident)) cls = "k";
        else if (prev === "def" || prev === "class") cls = "f";
        else if (BUILTINS.has(ident)) cls = "b";
      }
      out += cls ? `<span class="tk-${cls}">${escapeHtml(tok)}</span>` : escapeHtml(tok);
      if (ident) prev = ident; else if (!/^\s*$/.test(tok)) prev = "";
      last = m.index + tok.length;
    }
    return out + escapeHtml(code.slice(last));
  }

  function highlightConsole(code) {
    // Python REPL / traceback: highlight prompts and error lines.
    return code.split("\n").map(line => {
      if (/^(>>>|\.\.\.)( |$)/.test(line)) {
        return `<span class="tk-p">${escapeHtml(line.slice(0, 3))}</span>${highlightPython(line.slice(3))}`;
      }
      if (/^\w*(Error|Exception)\b/.test(line)) return `<span class="tk-e">${escapeHtml(line)}</span>`;
      return escapeHtml(line);
    }).join("\n");
  }

  function highlight(code, lang) {
    const l = (lang || "").toLowerCase();
    if (["python", "py", "python3", "py3"].includes(l)) return highlightPython(code);
    if (["pycon", "pytb", "console", "traceback"].includes(l) || /^>>> /m.test(code)) return highlightConsole(code);
    if (!l && /\b(def|import|print|class|return)\b/.test(code)) return highlightPython(code);
    return escapeHtml(code);
  }

  // ---------------------------------------------------------
  // Inline markdown
  // ---------------------------------------------------------

  function inline(text) {
    // Pull out code spans first so their contents aren't formatted.
    const codes = [];
    text = text.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _t, c) => {
      codes.push(c.trim() ? c.replace(/^ (.*) $/, "$1") : c);
      return `\u0000${codes.length - 1}\u0000`;
    });

    let h = escapeHtml(text);

    // Links: only http(s) and relative anchors are allowed.
    h = h.replace(/\[([^\]]+)\]\(((?:https?:\/\/|#)[^\s)]+)\)/g,
      (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    // Bare URLs
    h = h.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g,
      (_, pre, url) => `${pre}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);

    h = h.replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, "<strong><em>$1</em></strong>");
    h = h.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>");
    h = h.replace(/__(?=\S)([\s\S]*?\S)__(?!\w)/g, "<strong>$1</strong>");
    h = h.replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, "$1<em>$2</em>");
    h = h.replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, "$1<em>$2</em>");
    h = h.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");

    return h.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${escapeHtml(codes[+i])}</code>`);
  }

  // ---------------------------------------------------------
  // Block markdown
  // ---------------------------------------------------------

  const LIST_ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;

  function render(src) {
    const lines = String(src).replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let i = 0;

    const isBlank = l => /^\s*$/.test(l);
    const isFence = l => /^\s*(```|~~~)/.test(l);
    const isTableSep = l => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
    const startsBlock = l => isFence(l) || /^\s{0,3}(#{1,6}\s|>|(\*\s*){3,}$|(-\s*){3,}$|(_\s*){3,}$)/.test(l) || LIST_ITEM.test(l);

    while (i < lines.length) {
      const line = lines[i];

      if (isBlank(line)) { i++; continue; }

      // Fenced code
      const fence = line.match(/^(\s*)(```+|~~~+)\s*([\w+#.-]*)/);
      if (fence) {
        const marker = fence[2], lang = fence[3] || "", indent = fence[1].length;
        const body = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(marker)) {
          body.push(indent ? lines[i].replace(new RegExp(`^\\s{0,${indent}}`), "") : lines[i]);
          i++;
        }
        i++; // closing fence (or end of text while streaming)
        out.push(codeBlock(body.join("\n"), lang));
        continue;
      }

      // Heading
      const h = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (h) {
        const level = Math.min(h[1].length + 1, 6); // page owns h1
        out.push(`<h${level}>${inline(h[2])}</h${level}>`);
        i++; continue;
      }

      // Horizontal rule
      if (/^\s{0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line)) { out.push("<hr>"); i++; continue; }

      // Blockquote
      if (/^\s{0,3}>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) { body.push(lines[i].replace(/^\s{0,3}>\s?/, "")); i++; }
        out.push(`<blockquote>${render(body.join("\n"))}</blockquote>`);
        continue;
      }

      // Table
      if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const cells = l => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(c => c.trim());
        const aligns = cells(lines[i + 1]).map(c => c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "");
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && !isBlank(lines[i])) { rows.push(cells(lines[i])); i++; }
        const td = (tag, c, k) => `<${tag}${aligns[k] ? ` style="text-align:${aligns[k]}"` : ""}>${inline(c || "")}</${tag}>`;
        out.push(`<div class="table-wrap"><table><thead><tr>${head.map((c, k) => td("th", c, k)).join("")}</tr></thead>` +
          `<tbody>${rows.map(r => `<tr>${head.map((_, k) => td("td", r[k], k)).join("")}</tr>`).join("")}</tbody></table></div>`);
        continue;
      }

      // Lists (with nesting by indentation)
      if (LIST_ITEM.test(line)) {
        const block = [];
        while (i < lines.length) {
          const l = lines[i];
          if (LIST_ITEM.test(l)) { block.push(l); i++; continue; }
          if (isBlank(l)) {
            // A blank line continues the list only if the next line is indented or another item.
            const next = lines[i + 1];
            if (next !== undefined && (LIST_ITEM.test(next) || /^\s{2,}\S/.test(next))) { block.push(""); i++; continue; }
            break;
          }
          if (/^\s{2,}\S/.test(l) || !startsBlock(l)) {
            if (isFence(l)) {
              // fenced code inside a list item
              const marker = l.trim().slice(0, 3);
              block.push(l); i++;
              while (i < lines.length && !lines[i].trim().startsWith(marker)) { block.push(lines[i]); i++; }
              if (i < lines.length) { block.push(lines[i]); i++; }
              continue;
            }
            block.push(l); i++; continue;
          }
          break;
        }
        out.push(renderList(block));
        continue;
      }

      // Paragraph
      const para = [];
      while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i]) &&
        !(lines[i].includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]))) {
        para.push(lines[i].trim()); i++;
      }
      if (para.length) out.push(`<p>${inline(para.join("\n")).replace(/\n/g, "<br>")}</p>`);
      else { out.push(`<p>${inline(line)}</p>`); i++; }
    }
    return out.join("\n");
  }

  function renderList(block) {
    // Group lines into items at the shallowest indentation.
    const first = block.find(l => LIST_ITEM.test(l));
    const baseIndent = first.match(LIST_ITEM)[1].length;
    const ordered = /\d/.test(first.match(LIST_ITEM)[2]);
    const start = ordered ? parseInt(first.match(LIST_ITEM)[2], 10) : 1;
    const items = [];
    for (const l of block) {
      const m = l.match(LIST_ITEM);
      if (m && m[1].length <= baseIndent + 1) items.push([m[3]]);
      else if (items.length) items[items.length - 1].push(l.replace(new RegExp(`^\\s{0,${baseIndent + 4}}`), ""));
    }
    const lis = items.map(parts => {
      const [head, ...rest] = parts;
      const restText = rest.join("\n").replace(/^\n+|\n+$/g, "");
      const task = head.match(/^\[([ xX])\]\s+(.*)$/);
      const headHtml = task
        ? `<span class="task-box${task[1] !== " " ? " on" : ""}" aria-hidden="true"></span>${inline(task[2])}`
        : inline(head);
      return `<li>${headHtml}${restText ? render(restText) : ""}</li>`;
    }).join("");
    return ordered
      ? `<ol${start !== 1 ? ` start="${start}"` : ""}>${lis}</ol>`
      : `<ul>${lis}</ul>`;
  }

  function codeBlock(code, lang) {
    const label = lang ? escapeHtml(lang) : "code";
    return `<div class="code"><div class="code-head"><span class="code-lang">${label}</span>` +
      `<button type="button" class="code-copy" data-copy>Copy</button></div>` +
      `<pre><code>${highlight(code, lang)}</code></pre></div>`;
  }

  global.PyMarkdown = { render, inline, escapeHtml, highlight };
})(window);
