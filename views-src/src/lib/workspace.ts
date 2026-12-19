/**
 * 当前项目（0.5.0 起：一个项目可以是一组本地文件夹）。
 *
 * 优先订阅宿主推送的 `workspace:changed` 事件即时切换，同时保留低频轮询
 * `workspace.get()` 作为兜底（兼容未推送该事件的旧宿主）。轮询带在途防重，
 * 避免待机预热页在未激活期间堆积重复调用。
 *
 * 轮询的判断键不能只看主根路径：只在组里加 / 减一个文件夹时主根是不变的。
 * 组身份（projectId 或主根路径）与 roots 列表一起进键，任何一个变了都重载。
 */

import { invoke, on } from "./bridge";
import { normalizeRoots, projectKeyOf, type ProjectWorkspace } from "./roots";

export type Workspace = ProjectWorkspace;

const POLL_MS = 2000;

export function getWorkspace(): Promise<Workspace | null> {
  return invoke<Workspace | null>("workspace.get").catch(() => null);
}

/** 项目组的身份：组 id / 主根路径 + 全部 root 路径。 */
export function workspaceKey(workspace: Workspace | null): string | null {
  if (!workspace) return null;
  const roots = normalizeRoots(workspace).map((root) => root.path);
  return [projectKeyOf(workspace), ...roots, workspace.remote?.path ?? ""].join("\u0000");
}

export function watchWorkspace(onChange: (workspace: Workspace | null) => void): () => void {
  let last: string | null | undefined;
  let inFlight = false;
  let queued = false;
  let disposed = false;
  let version = 0;

  const apply = (workspace: Workspace | null) => {
    if (disposed) return;
    const key = workspaceKey(workspace);
    if (key === last) return;
    last = key;
    onChange(workspace);
  };

  const tick = async (requeue = false) => {
    if (disposed) return;
    if (inFlight) {
      if (requeue) queued = true;
      return;
    }
    inFlight = true;
    const seq = version;
    try {
      const workspace = await getWorkspace();
      if (!disposed && seq === version) {
        apply(workspace);
      }
    } finally {
      inFlight = false;
      if (queued && !disposed) {
        queued = false;
        void tick(false);
      }
    }
  };

  void tick(false);
  const unsubscribe = on("workspace:changed", (payload) => {
    if (disposed) return;
    version += 1;
    // Host broadcasts either a full Workspace payload or a lightweight signal;
    // when full workspace fields are present apply directly, otherwise re-read.
    if (payload && typeof payload === "object" && "path" in (payload as Record<string, unknown>)) {
      queued = false;
      apply(payload as Workspace);
    } else {
      void tick(true);
    }
  });
  const timer = window.setInterval(() => void tick(false), POLL_MS);
  return () => {
    disposed = true;
    window.clearInterval(timer);
    unsubscribe();
  };
}
