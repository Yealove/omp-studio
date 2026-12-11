import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  GitDiffReadModel,
  GitFileChange,
  GitFileState,
  GitLogListReadModel,
  GitProjectRepositoryRecord,
  GitRepositoryReadModel,
  StudioClient,
  WorkspaceId,
} from "@omp-studio/client-contract";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { Callout } from "../workspaces/StatusBits";
import { WorkspaceTabs } from "../workspaces/Workspace";
import { GitPatch } from "./GitPatch";
import {
  getPreviewProjectDiff,
  getPreviewProjectLog,
  getPreviewProjectRepository,
} from "../preview/projectRepositoriesPreview";
import "./projectRepositories.css";

type View = "changes" | "history";
type SelectedFile = { readonly path: string; readonly target: "working" | "staged" };

function stateMark(state: GitFileState): string {
  return ({ unmodified: "", modified: "M", added: "A", deleted: "D", renamed: "R", copied: "C", untracked: "U", conflicted: "!" })[state];
}

function changeMark(change: GitFileChange): string {
  if (change.conflicted) return "!";
  return stateMark(change.index !== "unmodified" ? change.index : change.worktree);
}

/**
 * Compact read-only panel used to prefetch a collapsed subproject and by the
 * preview fixture. Expanded real repositories use the full scoped Git panel.
 */
export function RepositoryGitPanel({ client, workspaceId, row, preview, zh }: {
  readonly client: StudioClient;
  readonly workspaceId: WorkspaceId;
  readonly row: GitProjectRepositoryRecord;
  readonly preview: boolean;
  readonly zh: boolean;
}) {
  const { t, resolvedLanguage } = useI18n();
  const tabsId = useId();
  const repositoryPath = row.projectPath === "" ? undefined : row.projectPath;
  const scope = useMemo(() => ({
    workspaceId,
    ...(repositoryPath === undefined ? {} : { repositoryPath }),
  }), [workspaceId, repositoryPath]);
  const [view, setView] = useState<View>("changes");
  const [repository, setRepository] = useState<GitRepositoryReadModel>();
  const [repositoryError, setRepositoryError] = useState<string>();
  const [selected, setSelected] = useState<SelectedFile>();
  const [diff, setDiff] = useState<GitDiffReadModel>();
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string>();
  const [log, setLog] = useState<GitLogListReadModel>();
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string>();
  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(resolvedLanguage === "zh" ? "zh-CN" : "en-US", { dateStyle: "medium" }),
    [resolvedLanguage],
  );
  const repositoryGeneration = useRef(0);
  const diffGeneration = useRef(0);
  const logGeneration = useRef(0);

  const readRepository = useCallback(async () => {
    if (preview) {
      setRepository(getPreviewProjectRepository(row));
      setRepositoryError(undefined);
      return;
    }
    const generation = ++repositoryGeneration.current;
    try {
      const value = await client.query("git.repository.get", scope);
      if (generation !== repositoryGeneration.current) return;
      setRepository(value);
      setRepositoryError(undefined);
    } catch (cause) {
      if (generation !== repositoryGeneration.current) return;
      setRepository(undefined);
      setRepositoryError(hostErrorMessage(cause, zh ? "无法读取该仓库状态" : "Cannot read this repository"));
    }
  }, [client, preview, row, scope, zh]);

  useEffect(() => {
    repositoryGeneration.current += 1;
    void readRepository();
    if (preview) return;
    const off = client.subscribe({ scope: "all" }, event => {
      if (event.kind !== "git.repository.changed") return;
      if (event.repository.workspaceId !== workspaceId) return;
      if ((event.repository.repositoryPath ?? "") !== row.projectPath) return;
      void readRepository();
    });
    return () => { repositoryGeneration.current += 1; off(); };
  }, [client, preview, readRepository, row.projectPath, workspaceId]);

  const repositoryLoaded = repository !== undefined;
  const staged = useMemo(() => repository?.changes.filter(change => change.index !== "unmodified") ?? [], [repository]);
  const working = useMemo(() => repository?.changes.filter(change => change.worktree !== "unmodified") ?? [], [repository]);

  // Preload the first changed file so every auto-opened repository also has
  // its Diff ready, and keep the selection valid as the status changes.
  useEffect(() => {
    if (repository === undefined) return;
    const first = staged[0] ?? working[0];
    const stillValid = selected !== undefined && repository.changes.some(change =>
      change.path === selected.path
      && (selected.target === "staged" ? change.index !== "unmodified" : change.worktree !== "unmodified"));
    if (stillValid) return;
    setSelected(first === undefined ? undefined : { path: first.path, target: staged[0] === undefined ? "working" : "staged" });
  }, [repository, selected, staged, working]);

  useEffect(() => {
    const generation = ++diffGeneration.current;
    if (selected === undefined) {
      setDiff(undefined);
      setDiffError(undefined);
      setDiffLoading(false);
      return;
    }
    if (preview) {
      setDiff(getPreviewProjectDiff(selected.path));
      setDiffError(undefined);
      setDiffLoading(false);
      return;
    }
    setDiffLoading(true);
    setDiffError(undefined);
    void client.query("git.diff.get", { ...scope, path: selected.path, target: selected.target }).then(
      value => { if (generation === diffGeneration.current) { setDiff(value); setDiffLoading(false); } },
      cause => {
        if (generation !== diffGeneration.current) return;
        setDiff(undefined);
        setDiffError(hostErrorMessage(cause, zh ? "无法读取 Diff" : "Cannot read the diff"));
        setDiffLoading(false);
      },
    );
    return () => { diffGeneration.current += 1; };
  }, [client, preview, repository?.revision, scope, selected, zh]);

  // Prefetch history for every opened repository, not only when the History
  // tab is selected; the tab then renders already-loaded commits.
  useEffect(() => {
    // Wait for the status read so an unknown/removed scope does not issue a
    // second history request, and the log is fetched once per revision.
    if (!preview && !repositoryLoaded) return;
    const generation = ++logGeneration.current;
    if (preview) {
      setLog(getPreviewProjectLog(row));
      setLogError(undefined);
      setLogLoading(false);
      return;
    }
    setLogLoading(true);
    setLogError(undefined);
    void client.query("git.log.list", { ...scope, limit: 30 }).then(
      value => { if (generation === logGeneration.current) { setLog(value); setLogLoading(false); } },
      cause => {
        if (generation !== logGeneration.current) return;
        setLog(undefined);
        setLogError(hostErrorMessage(cause, zh ? "无法读取提交历史" : "Cannot read the commit history"));
        setLogLoading(false);
      },
    );
    return () => { logGeneration.current += 1; };
  }, [client, preview, repositoryLoaded, repository?.revision, row, scope, zh]);

  const tabs = <WorkspaceTabs<View> id={tabsId} label={t("gitProjects.title")} value={view} onChange={setView} items={[
    { id: "changes", icon: "changes", label: t("gitProjects.changes"), badge: repository?.changes.length || undefined },
    { id: "history", icon: "history", label: t("gitProjects.history") },
  ]} />;

  const selectedChange = selected === undefined
    ? undefined
    : [...staged, ...working].find(change => change.path === selected.path && (selected.target === "staged" ? change.index !== "unmodified" : change.worktree !== "unmodified"));

  const diffBody = diffError !== undefined ? <Callout tone="error">{diffError}</Callout>
    : diffLoading ? <p className="git-projects-note" role="status">{t("git.readingDiff")}</p>
      : diff === undefined ? <p className="git-projects-note muted">{zh ? "选择文件查看 Diff" : "Select a file to view its diff"}</p>
        : diff.binary ? <p className="git-projects-note muted">{t("git.binaryDiff")}</p>
          : diff.patch.trim() === "" ? <p className="git-projects-note muted">{selectedChange?.worktree === "untracked" ? t("git.untrackedNoDiff") : zh ? "没有可显示的 Diff" : "No diff to display"}</p>
            : <div className="git-projects-diff"><GitPatch patch={diff.patch} split={false} /></div>;

  return <div className="git-projects-panel">
    {repositoryError !== undefined ? <Callout tone="error">{repositoryError}</Callout> : null}
    {repository !== undefined ? <div className="git-projects-gitbar">
      <span className="git-projects-gitstat" data-tone={repository.changes.some(change => change.conflicted) ? "danger" : undefined}>
        {repository.changes.length === 0 ? t("git.workingTreeClean") : t("gitProjects.filesChanged", { count: repository.changes.length })}
      </span>
      {repository.insertions !== undefined || repository.deletions !== undefined ? <span className="git-projects-gitstat muted">
        {`+${repository.insertions ?? 0} −${repository.deletions ?? 0}`}
      </span> : null}
      {repository.operation ? <span className="chip amber xs">{repository.operation}</span> : null}
    </div> : null}
    <div className="git-projects-tabs">{tabs}</div>
    {view === "changes" ? <>
      {repository?.unavailableReason !== undefined ? <Callout tone="warn">{repository.unavailableReason}</Callout> : null}
      {repository !== undefined && repository.changes.length === 0 ? <p className="git-projects-note muted">{t("git.workingTreeClean")}</p> : null}
      {staged.length > 0 ? <div className="git-projects-change-group">
        <p className="git-projects-label">{t("git.staged")}</p>
        <ul>{staged.map(change => <li key={`staged:${change.path}`}>
          <button type="button" className="git-projects-change" aria-pressed={selected?.path === change.path && selected.target === "staged"} onClick={() => setSelected({ path: change.path, target: "staged" })}>
            <span className="git-projects-change-mark" data-tone={change.conflicted ? "danger" : "warning"}>{changeMark(change)}</span>
            <span className="git-projects-change-path">{change.path}</span>
          </button>
        </li>)}</ul>
      </div> : null}
      {working.length > 0 ? <div className="git-projects-change-group">
        <p className="git-projects-label">{t("git.unstaged")}</p>
        <ul>{working.map(change => <li key={`working:${change.path}`}>
          <button type="button" className="git-projects-change" aria-pressed={selected?.path === change.path && selected.target === "working"} onClick={() => setSelected({ path: change.path, target: "working" })}>
            <span className="git-projects-change-mark" data-tone={change.conflicted ? "danger" : change.worktree === "untracked" ? "muted" : "warning"}>{changeMark(change)}</span>
            <span className="git-projects-change-path">{change.path}</span>
          </button>
        </li>)}</ul>
      </div> : null}
      {diffBody}
    </> : <>
      {logError !== undefined ? <Callout tone="error">{logError}</Callout> : null}
      {logLoading ? <p className="git-projects-note" role="status">{t("gitProjects.loading")}</p> : null}
      {log !== undefined && log.commits.length === 0 ? <p className="git-projects-note muted">{t("gitProjects.noCommits")}</p> : null}
      {log !== undefined && log.commits.length > 0 ? <ul className="git-projects-log">
        {log.commits.map(commit => <li key={commit.oid}>
          <span className="git-projects-log-subject" data-tip={commit.subject}>{commit.subject}</span>
          <span className="git-projects-log-meta">
            <code>{commit.oid.slice(0, 7)}</code>
            <span>{commit.authorName}</span>
            <span>{dateFormatter.format(new Date(commit.authorDate))}</span>
          </span>
        </li>)}
      </ul> : null}
    </>}
    <p className="git-projects-note muted"><Icon name="lock" extra="sm" /> {t("gitProjects.readOnly")}</p>
  </div>;
}
