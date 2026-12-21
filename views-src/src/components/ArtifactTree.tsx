import { useCallback, useState, type CSSProperties } from "react";
import type { T } from "../i18n";
import type { ArtifactStatus, ArtifactTree as ArtifactTreeModel, ArtifactTreeNode } from "../lib/artifactTree";
import { fileKey, type Artifact } from "../lib/sessionArtifacts";
import { FileIcon } from "../lib/fileIcons";
import { gitColor } from "../lib/git";

type Props = {
  t: T;
  tree: ArtifactTreeModel;
  /** Distinguishes collapse keys between file/turn scopes and sessions. */
  scope: string;
  statusOf: (item: Artifact) => ArtifactStatus;
  activeFileKey: string | null;
  activeVersionId?: string | null;
  matchByFile: boolean;
  onSelect: (item: Artifact) => void;
};

function Chevron() {
  return (
    <svg className="art-chevron" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function ArtifactTree({ t, tree, scope, statusOf, activeFileKey, activeVersionId, matchByFile, onSelect }: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = useCallback((key: string) => {
    setCollapsed(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const folderKey = (rootKey: string, path: string) => `${scope}:${rootKey}:${path}`;

  const renderNodes = (nodes: ArtifactTreeNode[], rootKey: string, depth: number) =>
    nodes.map((node, index) => {
      if (node.kind === "folder") {
        const key = folderKey(rootKey, node.path);
        const open = !collapsed.has(key);
        return (
          <div className="art-tree-folder" key={`folder:${node.path}:${index}`}>
            <button
              type="button"
              role="treeitem"
              aria-expanded={open}
              title={node.name}
              className="scm-group-toggle art-tree-toggle"
              style={{ "--art-depth": depth } as CSSProperties}
              onClick={() => toggle(key)}
            >
              <Chevron />
              <FileIcon name={node.name} isDirectory expanded={open} />
              <span className="scm-name">{node.name}</span>
            </button>
            {open && (
              <div className="art-tree-children" role="group">
                {renderNodes(node.children, rootKey, depth + 1)}
              </div>
            )}
          </div>
        );
      }

      const key = fileKey(node.item);
      const active = activeFileKey === key && (matchByFile || activeVersionId === node.item.versionId);
      const status = statusOf(node.item);
      return (
        <button
          key={`file:${node.item.versionId}:${index}`}
          type="button"
          role="treeitem"
          className="art-tree-file"
          data-selected={active ? "true" : undefined}
          aria-current={active ? "true" : undefined}
          title={node.item.path}
          style={{ "--art-depth": depth, "--scm-file-color": gitColor(status.kind) } as CSSProperties}
          onClick={() => onSelect(node.item)}
        >
          <FileIcon name={node.name} isDirectory={false} />
          <span className="scm-name">{node.name}</span>
          <span className="scm-status" aria-label={t(status.kind === "added" ? "gitAdded" : "gitModified")}>
            {status.glyph}
          </span>
        </button>
      );
    });

  return (
    <div className="art-tree" role="tree" aria-label={t("viewArtifacts")}>
      {tree.roots.map(root => {
        if (!tree.showRoots) {
          return (
            <div className="art-tree-root" key={root.key}>
              {renderNodes(root.children, root.key, 0)}
            </div>
          );
        }
        const key = `${scope}:root:${root.key}`;
        const open = !collapsed.has(key);
        return (
          <div className={`art-tree-root${root.current ? " is-current" : ""}`} key={root.key}>
            <button
              type="button"
              role="treeitem"
              aria-expanded={open}
              title={root.path || root.name}
              className="scm-group-toggle art-tree-toggle art-tree-root-toggle"
              style={{ "--art-depth": 0 } as CSSProperties}
              onClick={() => toggle(key)}
            >
              <Chevron />
              <FileIcon name={root.name} isDirectory expanded={open} />
              <span className="scm-name">{root.name}</span>
            </button>
            {open && (
              <div className="art-tree-children" role="group">
                {renderNodes(root.children, root.key, 1)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
