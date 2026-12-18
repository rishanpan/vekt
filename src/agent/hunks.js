import { diffLines } from "diff";

export function changeSet(before, after) {
  const changes = diffLines(before, after, { timeout: 500 }) || [
    { removed: true, value: before }, { added: true, value: after },
  ];
  const pieces = [];
  const hunks = [];
  let oldLine = 1;
  let newLine = 1;
  let current = null;
  const count = (value) => value ? value.split("\n").length - (value.endsWith("\n") ? 1 : 0) : 0;
  for (const change of changes) {
    if (!change.added && !change.removed) {
      current = null;
      pieces.push({ text: change.value });
      oldLine += count(change.value);
      newLine += count(change.value);
      continue;
    }
    if (!current) {
      current = { id: String(hunks.length + 1), oldLine, newLine, before: "", after: "" };
      hunks.push(current);
      pieces.push(current);
    }
    if (change.removed) { current.before += change.value; oldLine += count(change.value); }
    else { current.after += change.value; newLine += count(change.value); }
  }
  function apply(selected) {
    const ids = new Set(selected);
    return pieces.map((piece) => piece.id ? ids.has(piece.id) ? piece.after : piece.before : piece.text).join("");
  }
  return { hunks, apply };
}
