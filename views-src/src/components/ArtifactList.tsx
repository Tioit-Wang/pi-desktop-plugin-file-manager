import type { CSSProperties } from "react";
import type { T } from "../i18n";
import { flattenArtifactTree, type ArtifactStatus, type ArtifactTree as ArtifactTreeModel } from "../lib/artifactTree";
import { fileKey, type Artifact } from "../lib/sessionArtifacts";
import { FileIcon } from "../lib/fileIcons";
import { gitColor } from "../lib/git";

type Props = {
  t: T;
  tree: ArtifactTreeModel;
  statusOf: (item: Artifact) => ArtifactStatus;
  activeFileKey: string | null;
  activeVersionId?: string | null;
  matchByFile: boolean;
  onSelect: (item: Artifact) => void;
};

/** Flat artifact list. Paths keep root names when the tree has root headers. */
export function ArtifactList({ t, tree, statusOf, activeFileKey, activeVersionId, matchByFile, onSelect }: Props) {
  const entries = flattenArtifactTree(tree);
  return (
    <div className="art-list-view" data-artifact-layout="list" aria-label={t("viewArtifacts")}>
      {entries.map((entry, index) => {
        const key = fileKey(entry.item);
        const active = activeFileKey === key && (matchByFile || activeVersionId === entry.item.versionId);
        const status = statusOf(entry.item);
        return (
          <button
            key={`${entry.item.versionId}:${index}`}
            type="button"
            className="art-list-file"
            data-selected={active ? "true" : undefined}
            aria-current={active ? "true" : undefined}
            data-artifact-path={entry.path}
            title={entry.item.path}
            style={{ "--scm-file-color": gitColor(status.kind) } as CSSProperties}
            onClick={() => onSelect(entry.item)}
          >
            <FileIcon name={entry.name} isDirectory={false} />
            <span className="art-list-text">
              <span className="scm-name">{entry.name}</span>
              {entry.path !== entry.name && <span className="art-list-path">{entry.path}</span>}
            </span>
            <span className="scm-status" aria-label={t(status.kind === "added" ? "gitAdded" : "gitModified")}>
              {status.glyph}
            </span>
          </button>
        );
      })}
    </div>
  );
}
