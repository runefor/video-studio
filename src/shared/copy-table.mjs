// Both the browser and the local renderer read the same Markdown table.
// Escape a literal pipe or backslash with a backslash, as the writer does below.
export function parseCopyTable(markdown) {
  const copy = Object.create(null);
  for (const line of markdown.split(/\r?\n/)) {
    const row = /^\s*\|\s*([^|]+?)\s*\|\s*((?:\\.|[^|\\])*)/.exec(line);
    if (!row) continue;
    const [, key, value] = row;
    if (key === "key" || key === "키" || /^:?-+:?$/.test(key)) continue;
    copy[key] = value.trim().replace(/\\([|\\])/g, "$1");
  }
  return copy;
}

export function formatCopyTable(copy) {
  const rows = Object.entries(copy).map(([key, value]) => {
    const text = value.replace(/\s*\r?\n\s*/g, " ").replace(/[\\|]/g, "\\$&");
    return `| ${key} | ${text} |`;
  });
  return ["| key | text |", "| --- | --- |", ...rows, ""].join("\n");
}
