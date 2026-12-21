import { useEffect, useMemo, useRef, useState } from "react";
import type { Locale, T } from "../i18n";
import { invoke, on } from "../lib/bridge";
import { FileIcon } from "../lib/fileIcons";
import { baseNameOf, formatSize, formatTime, parentOf } from "../lib/format";
import { compareLines, fileKey, indexArtifacts, readVersion, type Artifact, type ArtifactPage, type Preview } from "../lib/sessionArtifacts";
import "../styles/artifacts.css";

type Props = { t: T; locale: Locale };
type Selection = { sessionId: string } | null;
const reasons = {
  tooLarge: "artifactLarge", quotaExceeded: "artifactQuota", captureLimit: "artifactLimit",
  previewLimit: "artifactPreviewLimit", binary: "artifactBinary", exists: "artifactExists",
  saveFailed: "artifactSaveFailed", notFound: "artifactMissing", missingOrChanged: "artifactMissing",
} as const;

function reason(code: string, translate: T) {
  return translate(Object.hasOwn(reasons, code) ? reasons[code as keyof typeof reasons] : "artifactError");
}

function PreviewPane({ item, previous, sessionId, t }: Props & { item: Artifact; previous?: Artifact; sessionId: string }) {
  const [snapshot, setSnapshot] = useState<Preview>();
  const [compare, setCompare] = useState(false);
  const [older, setOlder] = useState<Preview>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    const load = (version: Artifact, update: (value: Preview) => void) => {
      if (version.unavailable) return update({ unavailable: version.unavailable });
      readVersion(sessionId, version.versionId).then(value => {
        if (current) update(value);
      }, () => { if (current) update({ unavailable: "error" }); });
    };
    load(item, setSnapshot);
    if (previous && compare) load(previous, setOlder);
    return () => { current = false; };
  }, [sessionId, item.versionId, previous?.versionId, compare]);
  const diff = useMemo(() => compare && older && "text" in older && snapshot && "text" in snapshot
    ? compareLines(older.text, snapshot.text) : null, [compare, older, snapshot]);
  const act = async (action: "reveal" | "saveAs") => {
    setBusy(true);
    setStatus("");
    try {
      const result = await invoke<{ saved?: boolean; unavailable?: string }>(`session.artifacts.${action}`, {
        expectedSessionId: sessionId, versionId: item.versionId,
      });
      if (result.unavailable) setStatus(action === "reveal" ? t("artifactOriginalMissing") : reason(result.unavailable, t));
      else if (result.saved) setStatus(t("artifactSaved"));
    } catch { setStatus(t("artifactError")); }
    finally { setBusy(false); }
  };
  return <>
    <div className="art-actions">
      {previous && snapshot && "text" in snapshot && <button aria-pressed={compare} onClick={() => setCompare(!compare)}>{t(compare ? "artifactSnapshot" : "artifactCompare")}</button>}
      <button disabled={busy} onClick={() => void act("reveal")}>{t("artifactReveal")}</button>
      <button disabled={busy || !!item.unavailable} onClick={() => void act("saveAs")}>{t("artifactSave")}</button>
    </div>
    {status && <div role="status" className="art-notice">{status}</div>}
    <div className="art-preview">
      {!snapshot ? t("loading") : "unavailable" in snapshot ? reason(snapshot.unavailable, t) :
        "image" in snapshot ? <img alt={baseNameOf(item.path)} src={snapshot.image} /> : !compare ?
        <pre>{snapshot.text || t("artifactEmptyFile")}</pre> : !older ? t("loading") : "unavailable" in older ? reason(older.unavailable, t) :
        !diff ? t("artifactDiffLimit") : <pre>{diff.map((line, index) => <span key={index} data-change={line.kind}>
          {line.kind === "add" ? "+ " : line.kind === "remove" ? "− " : "  "}{line.text}{"\n"}</span>)}</pre>}
    </div>
  </>;
}

function History({ sessionId, locale, t }: Props & { sessionId: string }) {
  const [recent, setRecent] = useState(0);
  const [byTurn, setByTurn] = useState(false);
  const [page, setPage] = useState<ArtifactPage>();
  const [selected, setSelected] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const sequence = useRef(0);
  const load = async (beforeRevision?: number) => {
    const request = ++sequence.current;
    setError(false);
    setLoading(true);
    try {
      const result = await invoke<ArtifactPage>("session.artifacts.list", { expectedSessionId: sessionId, limit: 200,
        ...(recent ? { recentTurns: recent } : {}), ...(beforeRevision ? { beforeRevision } : {}) });
      if (sequence.current === request) setPage(old => beforeRevision && old ? { ...result, items: [...old.items, ...result.items] } : result);
    } catch {
      if (sequence.current === request) { setPage(undefined); setError(true); }
    } finally { if (sequence.current === request) setLoading(false); }
  };
  useEffect(() => {
    void load();
    return () => { sequence.current++; };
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
  const previous = versions[versions.indexOf(item) + 1];
  return <div className="art-history">
    <div className="art-toolbar">
      <strong>{t("viewArtifacts")}</strong>
      <div className="art-switch">{[false, true].map(turn => <button key={String(turn)} aria-pressed={byTurn === turn}
        onClick={() => setByTurn(turn)}>{t(turn ? "artifactByTurn" : "artifactByFile")}</button>)}</div>
      <label>{t("artifactRecent")}<input type="number" min={1} max={1000} placeholder={t("artifactAll")} value={recent || ""}
        onChange={event => {
          const count = Number(event.target.value);
          if (count !== recent && Number.isInteger(count) && count >= 0 && count <= 1000) {
            setPage(undefined); setSelected(""); setRecent(count);
          }
        }} />{t("artifactTurns")}</label>
      <button className="art-refresh" title={t("refresh")} aria-label={t("refresh")} onClick={() => setRefresh(value => value + 1)} disabled={loading}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M20 11a8 8 0 1 0-2 6 M20 5v6h-6" />
        </svg>
      </button>
    </div>
    {error || !item ? <div className="art-empty" role="status">{t(error ? "artifactError" : !page ? "loading" : recent ? "artifactEmptyRecent" : "artifactEmpty")}</div> :
      <div className="art-layout">
        <div className="art-list">
          <div className="art-count">{t("artifactCount", { files: files.size, turns: page?.turnCount ?? 0 })}</div>
          {rows.map((entry, index) => {
            const active = byTurn ? item.versionId === entry.versionId : fileKey(entry) === fileKey(item);
            const count = files.get(fileKey(entry))?.length ?? 0;
            return <div key={entry.versionId}>
              {byTurn && entry.turnNumber !== rows[index - 1]?.turnNumber && <h3>{t("artifactRound", { count: entry.turnNumber })}</h3>}
              <button title={entry.path} className="art-row" aria-current={active} onClick={() => setSelected(entry.versionId)}>
                <FileIcon name={baseNameOf(entry.path)} isDirectory={false} />
                <span className="art-name">{baseNameOf(entry.path)}</span>
                {!byTurn && count > 1 && <small>×{count}</small>}
                <span className="art-source" data-outcome={entry.outcome}>
                  {entry.outcome !== "completed" ? t(entry.outcome === "failed" ? "artifactFailed" : "artifactStopped") :
                    t(entry.source === "native" ? "artifactNative" : entry.source === "declared" ? "artifactDeclared" : "artifactOutput")}
                  {!byTurn && ` · ${t("artifactRound", { count: entry.turnNumber })}`}</span>
              </button>
            </div>;
          })}
          {page?.nextBeforeRevision && <button disabled={loading} onClick={() => void load(page.nextBeforeRevision ?? undefined)}>{t("artifactMore")}</button>}
        </div>
        <section className="art-detail">
          <strong>{baseNameOf(item.path)}</strong>
          <div className="art-path" title={item.path}>{parentOf(item.path) || t("artifactOutput")} · {formatSize(item.size)}</div>
          <select aria-label={t("artifactHistory")} value={item.versionId} onChange={event => setSelected(event.target.value)}>
            {versions.map((entry, index) => <option key={entry.versionId} value={entry.versionId}>
              {t("artifactRound", { count: entry.turnNumber })} · {formatTime(entry.createdAt, locale)} · #{versions.length - index}
              {entry.outcome !== "completed" && ` · ${t(entry.outcome === "failed" ? "artifactFailed" : "artifactStopped")}`}
            </option>)}
          </select>
          <PreviewPane key={`${item.versionId}:${previous?.versionId}`} {...{ item, previous, sessionId, locale, t }} />
        </section>
      </div>}
  </div>;
}

export function SessionArtifacts(props: Props) {
  const [session, setSession] = useState<Selection>();
  const [unsupported, setUnsupported] = useState(false);
  useEffect(() => {
    let initial = true;
    const off = on("session:activated", value => {
      initial = false;
      setUnsupported(false);
      setSession(value as Selection);
    });
    invoke<Selection>("session.getActive").then(value => { if (initial) setSession(value); }, () => { if (initial) setUnsupported(true); });
    return () => { initial = false; off(); };
  }, []);
  if (!session?.sessionId) return <div className="art-empty" role="status">{props.t(unsupported ? "artifactError" : session === undefined ? "loading" : "artifactSelect")}</div>;
  return <History key={session.sessionId} sessionId={session.sessionId} {...props} />;
}
