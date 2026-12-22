// Small helpers shared by the main page (app.js), the rating page (rate.js) and the admin console (admin.js).

export function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Only http(s) links are rendered, so user-supplied javascript:/data: URLs never become clickable.
export function safeHttpUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

export function doiToUrl(doi) {
  if (!doi) return "";
  if (doi.startsWith("http://") || doi.startsWith("https://")) return doi;
  if (doi.toLowerCase().startsWith("10.48550/arxiv.")) {
    return "https://arxiv.org/abs/" + doi.slice(15);
  }
  return "https://doi.org/" + doi;
}

export function paperUrl(item) {
  return doiToUrl(item.doi) || (item.arxiv ? `https://arxiv.org/abs/${item.arxiv}` : "") || safeHttpUrl(item.url) || "";
}

export function showToast(msg) {
  const host = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

export function csvCell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;  // keep spreadsheet apps from running formulas
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// UTF-8 with a BOM so Excel shows Chinese correctly
export function toCsv(rows) {
  return "\uFEFF" + rows.map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export function downloadText(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
