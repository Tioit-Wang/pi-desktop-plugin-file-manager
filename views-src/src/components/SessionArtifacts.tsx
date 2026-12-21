import { useEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import type { Base } from "../lib/appearance";
import type { Locale, T } from "../i18n";
import { invoke, on } from "../lib/bridge";
import { fileKey, indexArtifacts, type Artifact, type ArtifactPage } from "../lib/sessionArtifacts";
import { artifactStatus, buildArtifactTree, type ArtifactTreeContext } from "../lib/artifactTree";
import { IconButton } from "./IconButton";
import { GitIconPath } from "./GitIcons";
import { Segmented, segmentId } from "./Workbench";
import { Skeleton } from "./Skeleton";
import { ArtifactTree } from "./ArtifactTree";
import { ArtifactContent } from "./ArtifactPreview";
import "../styles/artifacts.css";

type SidebarState = { width: number; dragging: boolean; splitter: HTMLAttributes<HTMLDivElement> };

type Props = {
  t: T;
  locale: Locale;
  base: Base;
  remoteReadOnly: boolean;
  currentPath: string | null;
  currentName?: string | null;
  roots: { path: string; name: string }[];
  sidebarOpen: boolean;
  sidebar: SidebarState;
  tablePageSize: number;
  onTablePageSize: (size: number) => void;
  onLink: (url: string) => void;
};

type Selection = { sessionId: string } | null;

function BoxGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 7 12 2l9 5v10l-9 5-9-5z" />
      <path d="M3 7l9 5 9-5M12 12v10" />
    </svg>
  );
}

function ArtifactEmptyContent({ t, message }: { t: T; message: string }) {
  return (
    <>
      <div className="fm-document-tabs" role="tablist" aria-label={t("openDocuments")}>
        <span className="fm-tabs-empty">{t("viewArtifacts")}</span>
      </div>
      <div className="fm-views">
        <div className="fm-empty">
          <span className="fm-empty-glyph"><BoxGlyph /></span>
          <h3>{t("viewArtifacts")}</h3>
          <p>{message}</p>
        </div>
      </div>
    </>
  );
}

function ArtifactFrame({ t, sidebarOpen, sidebar, sidebarBody, content }: Props & {
  sidebarBody: ReactNode;
  content: ReactNode;
}) {
  return (
    <>
      <aside
        id="fm-sidebar"
        className="fm-sidebar"
        role="tabpanel"
        hidden={!sidebarOpen}
        style={{ width: sidebar.width }}
        aria-labelledby={segmentId("fm-sidebar", "artifacts")}
      >
        {sidebarOpen ? sidebarBody : null}
      </aside>
      {sidebarOpen ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("sidebarWidth")}
          aria-controls="fm-sidebar"
          className="fm-gutter"
          {...sidebar.splitter}
        />
      ) : null}
      <section className="fm-content" aria-label={t("viewArtifacts")}>{content}</section>
    </>
  );
}

function ArtifactStatusFrame(props: Props & { message: string }) {
  const { t, message } = props;
  const sidebarBody = (
    <>
      <div className="fm-side-head">
        <span className="fm-side-title">{t("viewArtifacts")}</span>
      </div>
      <div className="fm-side-body">
        <p className="fm-side-hint" role="status">{message}</p>
      </div>
    </>
  );
  return (
    <ArtifactFrame {...props} sidebarBody={sidebarBody} content={<ArtifactEmptyContent t={t} message={message} />} />
  );
}

function History({ sessionId, ...props }: Props & { sessionId: string }) {
  const { t, locale, base, sidebarOpen, sidebar } = props;
  const [recent, setRecent] = useState(0);
  const [byTurn, setByTurn] = useState(false);
  const [page, setPage] = useState<ArtifactPage>();
  const [selected, setSelected] = useState("");
  const [collapsedTurns, setCollapsedTurns] = useState<Set<number>>(new Set());
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const sequence = useRef(0);

  const load = async (beforeRevision?: number) => {
    const request = ++sequence.current;
    setError(false);
    setLoading(true);
    try {
      const result = await invoke<ArtifactPage>("session.artifacts.list", {
        expectedSessionId: sessionId,
        limit: 200,
        ...(recent ? { recentTurns: recent } : {}),
        ...(beforeRevision ? { beforeRevision } : {}),
      });
      if (sequence.current === request) {
        setPage(old => beforeRevision && old ? { ...result, items: [...old.items, ...result.items] } : result);
      }
    } catch {
      if (sequence.current === request) {
        setPage(undefined);
        setError(true);
      }
    } finally {
      if (sequence.current === request) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    return () => { sequence.current++; };
    // Session identity is the component key; recent and refresh are the reload inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recent, refresh]);

  useEffect(() => {
    let timer: number | undefined;
    const changed = (payload: unknown) => {
      if ((payload as Selection)?.sessionId !== sessionId || timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; setRefresh(value => value + 1); }, 120);
    };
    const off = [on("session:artifactsChanged", changed), on("session:turnEnded", changed), on("session:activated", changed)];
    return () => { off.forEach(stop => stop()); window.clearTimeout(timer); };
  }, [sessionId]);

  const { files, rows } = useMemo(() => indexArtifacts(page?.items ?? [], byTurn), [page, byTurn]);
  const item = page?.items.find(entry => entry.versionId === selected) ?? rows[0];
  const versions = item ? files.get(fileKey(item)) ?? [] : [];
  const previous = item ? versions[versions.indexOf(item) + 1] : undefined;
  const statusOf = (entry: Artifact) => artifactStatus(files.get(fileKey(entry)) ?? [], entry);
  const treeContext: ArtifactTreeContext = {
    currentPath: props.currentPath,
    currentName: props.currentName,
    roots: props.roots,
  };

  const toggleTurn = (turn: number) => {
    setCollapsedTurns(previousTurns => {
      const next = new Set(previousTurns);
      if (next.has(turn)) next.delete(turn);
      else next.add(turn);
      return next;
    });
  };

  const turns = useMemo(() => {
    const groups: { turn: number; items: Artifact[] }[] = [];
    for (const entry of rows) {
      const last = groups[groups.length - 1];
      if (last && last.turn === entry.turnNumber) last.items.push(entry);
      else groups.push({ turn: entry.turnNumber, items: [entry] });
    }
    return groups;
  }, [rows]);

  const select = (entry: Artifact) => setSelected(entry.versionId);

  const sidebarBody = (
    <>
      <div className="fm-side-head">
        <span className="fm-side-title">{t("viewArtifacts")}</span>
        <span className="fm-side-actions">
          <IconButton small label={t("refresh")} disabled={loading} onClick={() => setRefresh(value => value + 1)}>
            <GitIconPath name="refresh" />
          </IconButton>
        </span>
      </div>
      <div className="fm-side-body fm-side-body-flush">
        <div className="art-controls">
          <Segmented<"file" | "turn">
            className="fm-seg art-mode"
            label={t("viewArtifacts")}
            panelId="fm-artifact-list"
            value={byTurn ? "turn" : "file"}
            options={[
              { value: "file", label: t("artifactByFile") },
              { value: "turn", label: t("artifactByTurn") },
            ]}
            onChange={value => setByTurn(value === "turn")}
          />
          <label className="art-recent">
            {t("artifactRecent")}
            <input
              type="number"
              min={1}
              max={1000}
              placeholder={t("artifactAll")}
              value={recent || ""}
              onChange={event => {
                const raw = event.target.value;
                const count = raw === "" ? 0 : Number(raw);
                if (count !== recent && Number.isInteger(count) && count >= 0 && count <= 1000) {
                  setPage(undefined);
                  setSelected("");
                  setRecent(count);
                }
              }}
            />
            {t("artifactTurns")}
          </label>
        </div>
        <div
          className="scm-list art-list"
          id="fm-artifact-list"
          role="tabpanel"
          aria-labelledby={segmentId("fm-artifact-list", byTurn ? "turn" : "file")}
        >
          {error ? (
            <p className="scm-guide" role="status">{t("artifactError")}</p>
          ) : !page ? (
            <Skeleton kind="list" label={t("loading")} />
          ) : !rows.length ? (
            <p className="scm-guide" role="status">{t(recent ? "artifactEmptyRecent" : "artifactEmpty")}</p>
          ) : byTurn ? (
            turns.map(group => {
              const collapsed = collapsedTurns.has(group.turn);
              const label = t("artifactRound", { count: group.turn });
              return (
                <section className={`scm-group art-turn-group${collapsed ? " is-collapsed" : ""}`} key={group.turn} aria-label={label}>
                  <h3>
                    <button
                      type="button"
                      className="scm-group-toggle"
                      aria-expanded={!collapsed}
                      aria-label={`${label} (${group.items.length})`}
                      onClick={() => toggleTurn(group.turn)}
                    >
                      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                      </svg>
                      <span>{label}</span>
                      <span className="scm-count">{group.items.length}</span>
                    </button>
                  </h3>
                  {!collapsed && (
                    <ArtifactTree
                      key={`turn:${sessionId}:${group.turn}`}
                      t={t}
                      tree={buildArtifactTree(group.items, treeContext)}
                      scope={`turn:${group.turn}`}
                      statusOf={statusOf}
                      activeFileKey={item ? fileKey(item) : null}
                      activeVersionId={item?.versionId}
                      matchByFile={false}
                      onSelect={select}
                    />
                  )}
                </section>
              );
            })
          ) : (
            <ArtifactTree
              key={`file:${sessionId}`}
              t={t}
              tree={buildArtifactTree(rows, treeContext)}
              scope="file"
              statusOf={statusOf}
              activeFileKey={item ? fileKey(item) : null}
              activeVersionId={item?.versionId}
              matchByFile
              onSelect={select}
            />
          )}
          {page?.nextBeforeRevision && (
            <div className="art-more-wrap">
              <button type="button" className="fm-tbtn" disabled={loading}
                onClick={() => void load(page.nextBeforeRevision ?? undefined)}>
                {t("artifactMore")}
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );

  const emptyMessage = t(error ? "artifactError" : !page ? "loading" : recent ? "artifactEmptyRecent" : "artifactEmpty");
  const content = item ? (
    <ArtifactContent
      key={`${sessionId}:${item.versionId}`}
      t={t}
      locale={locale}
      base={base}
      sessionId={sessionId}
      item={item}
      previous={previous}
      versions={versions}
      status={statusOf(item)}
      displayPath={item.path}
      tablePageSize={props.tablePageSize}
      onTablePageSize={props.onTablePageSize}
      onSelectVersion={setSelected}
      onLink={props.onLink}
    />
  ) : (
    <ArtifactEmptyContent t={t} message={emptyMessage} />
  );

  return (
    <ArtifactFrame
      {...props}
      t={t}
      sidebarOpen={sidebarOpen}
      sidebar={sidebar}
      sidebarBody={sidebarBody}
      content={content}
    />
  );
}

export function SessionArtifacts(props: Props) {
  const [session, setSession] = useState<Selection>();
  const [unsupported, setUnsupported] = useState(false);

  useEffect(() => {
    if (props.remoteReadOnly) return;
    let initial = true;
    const off = on("session:activated", value => {
      initial = false;
      setUnsupported(false);
      setSession(value as Selection);
    });
    invoke<Selection>("session.getActive").then(
      value => { if (initial) setSession(value); },
      () => { if (initial) setUnsupported(true); },
    );
    return () => { initial = false; off(); };
  }, [props.remoteReadOnly]);

  if (props.remoteReadOnly) {
    return <ArtifactStatusFrame {...props} message={props.t("artifactRemote")} />;
  }
  if (!session?.sessionId) {
    return (
      <ArtifactStatusFrame
        {...props}
        message={props.t(unsupported ? "artifactError" : session === undefined ? "loading" : "artifactSelect")}
      />
    );
  }
  return <History key={session.sessionId} sessionId={session.sessionId} {...props} />;
}
