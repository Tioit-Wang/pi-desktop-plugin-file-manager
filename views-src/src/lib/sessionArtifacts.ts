import { invoke } from "./bridge";

export type Artifact = {
  versionId: string;
  revision: number;
  turnNumber: number;
  source: "native" | "managed-output" | "declared";
  path: string;
  outcome: "completed" | "failed" | "stopped";
  createdAt: number;
  size: number;
  unavailable: "tooLarge" | "quotaExceeded" | "captureLimit" | null;
};

export type ArtifactPage = { items: Artifact[]; turnCount: number; nextBeforeRevision: number | null };
export type Preview = { text: string } | { image: string } | { unavailable: string };

export function fileKey(item: Artifact) {
  return `${item.source === "managed-output" ? "output" : "file"}:${item.path}`;
}

function rank(item: Artifact) {
  return item.outcome !== "completed" ? 2 : item.source === "native" ? 1 : 0;
}

export function indexArtifacts(items: Artifact[], byTurn: boolean) {
  const files = new Map<string, Artifact[]>();
  for (const item of items) {
    const key = fileKey(item);
    const history = files.get(key);
    if (history) history.push(item);
    else files.set(key, [item]);
  }
  const rows = byTurn ? [...items] : Array.from(files.values(), versions => versions[0]);
  rows.sort((left, right) => (byTurn ? right.turnNumber - left.turnNumber : 0) ||
    rank(left) - rank(right) || right.revision - left.revision);
  return { files, rows };
}

export async function readVersion(expectedSessionId: string, versionId: string): Promise<Preview> {
  const result = await invoke<{ base64: string } | { unavailable: string }>("session.artifacts.preview", { expectedSessionId, versionId });
  if ("unavailable" in result) return result;
  const bytes = Uint8Array.from(atob(result.base64), char => char.charCodeAt(0));
  const mime = bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71 ? "png" :
    bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? "jpeg" : null;
  if (mime) return { image: `data:image/${mime};base64,${result.base64}` };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (!text.includes("\0")) return { text };
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  return { unavailable: "binary" };
}

export function compareLines(previous: string, current: string) {
  const before = previous.split("\n");
  const after = current.split("\n");
  const width = after.length + 1;
  if ((before.length + 1) * width > 1_000_000 || before.length + after.length > 5000) return null;
  const common = new Uint16Array((before.length + 1) * width);
  for (let row = before.length - 1; row >= 0; row--) {
    for (let column = after.length - 1; column >= 0; column--) {
      const offset = row * width + column;
      common[offset] = before[row] === after[column] ? common[offset + width + 1] + 1 :
        Math.max(common[offset + 1], common[offset + width]);
    }
  }
  const lines: { kind: "add" | "remove" | "same"; text: string }[] = [];
  let row = 0, column = 0;
  while (row < before.length || column < after.length) {
    const offset = row * width + column;
    if (before[row] === after[column]) {
      lines.push({ kind: "same", text: before[row++] });
      column++;
    } else if (column === after.length || (row < before.length && common[offset + width] >= common[offset + 1])) {
      lines.push({ kind: "remove", text: before[row++] });
    } else {
      lines.push({ kind: "add", text: after[column++] });
    }
  }
  return lines;
}
