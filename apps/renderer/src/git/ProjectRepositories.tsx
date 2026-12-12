import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { GitProjectListReadModel, GitProjectRepositoryRecord, StudioClient, WorkspaceId } from "@omp-studio/client-contract";

import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { getPreviewProjectRepositories } from "../preview/projectRepositoriesPreview";
import { Callout } from "../workspaces/StatusBits";
import { RepositoryGitPanel } from "./RepositoryGitPanel";
import { GitQuickCard } from "./GitQuickCard";
import { GitWorkspaceProvider } from "./GitWorkspaceContext";
import { WorkspaceEmpty } from "../workspaces/Workspace";
import "./projectRepositories.css";

type ReadState = {
  readonly source: string;
  readonly list?: GitProjectListReadModel;
  readonly error?: string;
  readonly loading: boolean;
};

/**
 * One project's repository inventory: every repository under the selected
 * project directory with its branch, sync state and working-tree tally.
 *
 * Expanding a nested repository mounts the same Git quick card as the
 * project quick card, scoped to that repository (reads, writes and GitHub).
 */
export function ProjectRepositoriesPane({ client, workspaceId, workspaceName, emptyAction }: {
  readonly client: StudioClient;
  readonly workspaceId?: WorkspaceId | undefined;
  readonly workspaceName?: string | undefined;
  /** Rendered under the empty state, e.g. the Git panel's initialize action. */
  readonly emptyAction?: ReactNode | undefined;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const source = `${preview ? "preview" : "real"}:${workspaceId ?? "none"}`;
  const [state, setState] = useState<ReadState>({ source, loading: false });
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [manualRevision, setManualRevision] = useState(0);
  const generation = useRef(0);

  const read = useCallback(async (refresh = false) => {
    if (preview || workspaceId === undefined) return;
    const current = ++generation.current;
    setState(previous => ({ ...(previous.source === source ? previous : { source }), source, loading: true }));
    try {
      const list = await client.query("git.projects.list", { workspaceId, ...(refresh ? { refresh: true } : {}) });
      if (generation.current !== current) return;
      setState({ source, list, loading: false });
    } catch (cause) {
      if (generation.current !== current) return;
      setState({ source, loading: false, error: hostErrorMessage(cause, zhRef.current ? "无法扫描项目内的 Git 仓库" : "Cannot scan Git repositories in this project") });
    }
  }, [client, preview, source, workspaceId]);

  useEffect(() => {
    generation.current += 1;
    setExpanded(new Set());
    if (preview || workspaceId === undefined) return;
    void read();
    // The Host pushes a change notice for repositories it understands as
    // workspaces; a nested repository usually is not one, so the panel also
    // refreshes on demand rather than assuming notifications cover the tree.
    const off = client.subscribe({ scope: "all" }, event => {
      if (event.kind === "git.repository.changed" && event.repository.workspaceId === workspaceId) void read();
    });
    return () => { generation.current += 1; off(); };
  }, [client, read, preview, workspaceId]);

  const list = useMemo(() => {
    if (preview) return getPreviewProjectRepositories(zh);
    return state.source === source ? state.list : undefined;
  }, [preview, state, source, zh]);
  const error = preview ? undefined : state.source === source ? state.error : undefined;
  const loading = !preview && (state.source !== source || state.loading) && list === undefined;

  // Preview data exists without a Host workspace, so the demo panel never
  // claims "choose a project" on top of the fixture list.
  const hasProject = preview || workspaceId !== undefined;
  const totalChanged = list?.repositories.reduce((sum, row) => sum + row.changedFiles, 0) ?? 0;
  const totalConflicted = list?.repositories.reduce((sum, row) => sum + row.conflictedFiles, 0) ?? 0;
  // Hosts that predate repository scopes omit this flag; never send them a
  // `repositoryPath`, which they would ignore and read as the project root.
  const scopedReads = list?.rootIsRepository !== undefined;
  // Grouped subprojects keep their rows collapsed but prefetch status, Diff
  // and history, so expanding one shows already-loaded data.
  const prefetchRepositories = list?.rootIsRepository === false && scopedReads;

  const toggle = (repositoryId: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(repositoryId)) next.delete(repositoryId);
    else next.add(repositoryId);
    return next;
  });

  return <section className="git-projects" aria-label={t("gitProjects.title")}>
    <header className="git-projects-head">
      <Icon name="branch" extra="sm" />
      <span className="git-projects-name" data-tip={workspaceName}>{workspaceName ?? t("gitProjects.title")}</span>
      {preview && marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
      <button type="button" className="icon-btn small" aria-label={t("gitProjects.refresh")} data-tip={t("gitProjects.refresh")} disabled={preview || loading} onClick={() => { setManualRevision(value => value + 1); void read(true); }}>
        <Icon name="refresh" extra="sm" />
      </button>
    </header>
    {!hasProject ? <WorkspaceEmpty icon="branch" title={t("gitProjects.noProject")} /> : null}
    {hasProject && loading && list === undefined ? <p className="git-projects-note" role="status">{t("gitProjects.scanning")}</p> : null}
    {error !== undefined ? <Callout tone="error">{error}</Callout> : null}
    {list !== undefined && list.repositories.length === 0 ? <WorkspaceEmpty icon="branch" title={t("gitProjects.empty")}>{t("gitProjects.emptyDetail")}</WorkspaceEmpty> : null}
    {(error !== undefined || (list !== undefined && list.repositories.length === 0)) && emptyAction !== undefined ? <div className="git-projects-empty-action">{emptyAction}</div> : null}
    {list !== undefined && list.repositories.length > 0 ? <>
      <p className="git-projects-summary">{t("gitProjects.summary", { count: list.repositories.length, changed: totalChanged, conflicted: totalConflicted })}</p>
      {list.truncated ? <p className="git-projects-note" role="note">{t("gitProjects.truncated")}</p> : null}
      <ul className="git-projects-list">
        {list.repositories.map(row => <RepositoryRow
          key={`${row.repositoryId}:${row.projectPath}`}
          row={row}
          zh={zh}
          t={t}
          client={client}
          workspaceId={workspaceId}
          preview={preview}
          scopedReads={scopedReads}
          prefetch={prefetchRepositories}
          refreshKey={manualRevision}
          open={expanded.has(row.repositoryId)}
          onToggle={() => toggle(row.repositoryId)}
        />)}
      </ul>
    </> : null}
  </section>;
}

function syncLabel(row: GitProjectRepositoryRecord): string | undefined {
  const parts = [
    row.ahead > 0 ? `↑${row.ahead}` : undefined,
    row.behind > 0 ? `↓${row.behind}` : undefined,
    row.stashCount > 0 ? `⚑${row.stashCount}` : undefined,
  ].filter(Boolean);
  return parts.length === 0 ? undefined : parts.join(" ");
}

function RepositoryRow({ row, zh, t, client, workspaceId, preview, scopedReads, prefetch, refreshKey, open, onToggle }: {
  readonly row: GitProjectRepositoryRecord;
  readonly zh: boolean;
  readonly t: (key: string) => string;
  readonly client: StudioClient;
  readonly workspaceId?: WorkspaceId | undefined;
  readonly preview: boolean;
  readonly scopedReads: boolean;
  readonly prefetch: boolean;
  readonly refreshKey: number;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const branch = row.branch ?? (row.detached ? (zh ? "分离 HEAD" : "detached HEAD") : row.unborn ? (zh ? "尚无提交" : "no commits") : undefined);
  const sync = syncLabel(row);
  const clean = row.changedFiles === 0;
  return <li className="git-projects-row" data-unavailable={row.unavailableReason === undefined ? undefined : true}>
    <button type="button" className="git-projects-main" aria-expanded={open} onClick={onToggle}>
      <Icon name={open ? "chevron-d" : "chevron-r"} extra="sm" />
      <span className="git-projects-row-name">
        <strong>{row.name}</strong>
        {row.projectPath ? <small className="muted">{row.projectPath}</small> : null}
      </span>
      <span className="git-projects-row-branch" data-tip={row.upstream ?? branch}>
        <Icon name="branch" extra="sm" />{branch ?? "—"}
      </span>
      <span className="git-projects-row-sync">{sync ?? ""}</span>
      <span className="git-projects-row-count" data-tone={row.conflictedFiles > 0 ? "danger" : clean ? "normal" : "warning"}>
        {row.unavailableReason !== undefined ? (zh ? "不可用" : "Unavailable") : clean ? (zh ? "干净" : "Clean") : `${row.changedFiles}`}
      </span>
      {row.operation ? <span className="chip amber xs">{row.operation}</span> : null}
      {row.registered ? <span className="chip gray xs" data-tip={zh ? "该项目根目录已在项目列表中" : "This repository root is already a project"}>{zh ? "项目" : "Project"}</span> : null}
    </button>
    {open ? <div className="git-projects-detail">
      {row.unavailableReason !== undefined ? <p className="git-projects-note" role="status">{row.unavailableReason}</p> : null}
      {!scopedReads ? <Callout tone="warn">{t("gitProjects.hostNeedsRestart")}</Callout>
        : preview || workspaceId === undefined
          ? <RepositoryGitPanel key={`${row.repositoryId}:${refreshKey}`} client={client} workspaceId={workspaceId ?? ("preview-git" as WorkspaceId)} row={row} preview={preview} zh={zh} />
          : <div className="git-projects-embedded-git">
            <GitWorkspaceProvider refreshToken={refreshKey} client={client} workspaceId={workspaceId} {...(row.projectPath ? { repositoryPath: row.projectPath } : {})}>
              <GitQuickCard client={client} workspaceId={workspaceId} {...(row.projectPath ? { repositoryPath: row.projectPath } : {})} workspaceName={row.name} visible worktrees={null} onOpen={() => {}} onReference={() => {}} onCommitReference={() => {}} />
            </GitWorkspaceProvider>
          </div>}
    </div> : prefetch && scopedReads ? <div className="git-projects-detail" hidden>
      <RepositoryGitPanel key={`${row.repositoryId}:${refreshKey}`} client={client} workspaceId={workspaceId ?? ("preview-git" as WorkspaceId)} row={row} preview={preview} zh={zh} />
    </div> : null}
  </li>;
}
