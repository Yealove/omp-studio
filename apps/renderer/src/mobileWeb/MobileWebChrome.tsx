import { useEffect, useMemo, useState } from "react";
import { Icon, type IconName } from "../icons";
import { useDock } from "../dock/DockContext";
import { isInstancePanelId, isScopedPanelId, type PanelId } from "../dock/types";
import { useI18n } from "../i18n";
import { ExecutionTargetPicker } from "../workspaces/ExecutionTargetPicker";
import type { Route } from "../workbench/types";

export type MobileWebStatus = { readonly tone: "running" | "waiting" | "error"; readonly label: string };

const PRIMARY: readonly PanelId[] = ["files", "browser", "terminal", "changes", "git", "agents", "jobs", "environment", "context"];

type Sheet = "tools" | "more" | null;

/** Phone/tablet chrome for the mobile Web entry. It adds only navigation and
 * hosting: every action still runs through the existing shell callbacks and
 * every tool renders through the original dock panel definitions. */
export function MobileWebChrome({
  title, status, sidebarOpen, onToggleSidebar, panelOpen, onClosePanel, onOpenBottom, pageOpen,
  onOpenPalette, onRoute, onToggleTheme, theme, pureChat, onOpenTokenUsage, onOpenPlanUsage,
  onOpenResidentProcesses, residentProcessesWritable = true,
}: {
  title: string;
  status: MobileWebStatus | undefined;
  sidebarOpen: boolean;
  /** Desktop-sized shells keep the desktop sidebar; the drawer button is touch-only. */
  onToggleSidebar?: (() => void) | undefined;
  panelOpen: boolean;
  onClosePanel: () => void;
  onOpenBottom: () => void;
  pageOpen: boolean;
  onOpenPalette: () => void;
  onRoute: (route: Route) => void;
  onToggleTheme: () => void;
  theme: "light" | "dark";
  pureChat: boolean;
  onOpenTokenUsage: () => void;
  onOpenPlanUsage: () => void;
  onOpenResidentProcesses?: (() => void) | undefined;
  readonly residentProcessesWritable?: boolean;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { definitions, store, preferences } = useDock();
  const [sheet, setSheet] = useState<Sheet>(null);
  const available = useMemo(() => definitions.filter(definition =>
    definition.id !== "agent-detail" && !isInstancePanelId(definition.id) && !isScopedPanelId(definition.id)), [definitions]);
  const primary = useMemo(() => PRIMARY.flatMap(id => available.find(definition => definition.id === id) ?? []), [available]);
  const rest = useMemo(() => available.filter(definition => !PRIMARY.includes(definition.id)), [available]);

  const openTool = (panel: PanelId) => {
    setSheet(null);
    if (pageOpen) onRoute("workbench");
    if (preferences.locked) store.dispatch({ type: "open", panel });
    else store.openIn(panel, { region: "right" });
  };

  useEffect(() => {
    if (sheet === null && !sidebarOpen && !panelOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], .xterm')) return;
      event.preventDefault();
      if (sheet !== null) setSheet(null);
      else if (sidebarOpen && onToggleSidebar) onToggleSidebar();
      else if (panelOpen) onClosePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheet, sidebarOpen, panelOpen, onToggleSidebar, onClosePanel]);

  const usageItems: ReadonlyArray<{ icon: IconName; label: string; run: () => void }> = [
    { icon: "chart", label: zh ? "Token 用量" : "Token usage", run: () => { setSheet(null); onOpenTokenUsage(); } },
    { icon: "package", label: zh ? "套餐用量" : "Plan usage", run: () => { setSheet(null); onOpenPlanUsage(); } },
    { icon: "timeline", label: zh ? "用量统计" : "Usage statistics", run: () => { setSheet(null); onRoute("statistics"); } },
  ];

  const moreItems: ReadonlyArray<{ icon: IconName; label: string; run: () => void }> = [
    { icon: "search", label: zh ? "命令面板" : "Command palette", run: () => { setSheet(null); onOpenPalette(); } },
    { icon: "history", label: zh ? "对话历史" : "History", run: () => { setSheet(null); onRoute("history"); } },
    ...(!pureChat ? [{ icon: "bot" as IconName, label: "Agent Hub", run: () => { setSheet(null); onRoute("agent-hub"); } }] : []),
    { icon: "sparkles", label: zh ? "模型配置" : "Models", run: () => { setSheet(null); onRoute("model-config"); } },
    ...(onOpenResidentProcesses === undefined ? [] : [{
      icon: "pulse" as IconName,
      label: residentProcessesWritable ? t("residents.title") : `${t("residents.title")} · ${t("residents.mobile.readOnly")}`,
      run: () => { setSheet(null); onOpenResidentProcesses(); },
    }]),
    { icon: "settings", label: zh ? "设置" : "Settings", run: () => { setSheet(null); onRoute("settings"); } },
    { icon: "home", label: zh ? "首页" : "Home", run: () => { setSheet(null); onRoute("home"); } },
    { icon: "panel-bottom", label: zh ? "展开底栏" : "Expand bottom panel", run: () => { setSheet(null); onOpenBottom(); } },
    { icon: theme === "dark" ? "light" : "moon", label: zh ? "切换主题" : "Toggle theme", run: () => { setSheet(null); onToggleTheme(); } },
  ];

  return (
    <>
      {sidebarOpen && onToggleSidebar ? (
        <>
          <button
            type="button"
            className="mobile-web-backdrop"
            aria-label={zh ? "关闭侧栏" : "Close sidebar"}
            onClick={onToggleSidebar}
          />
          <button
            type="button"
            className="mobile-web-drawer-close"
            aria-label={zh ? "关闭侧栏" : "Close sidebar"}
            onClick={onToggleSidebar}
          >
            <Icon name="x" />
          </button>
        </>
      ) : null}

      <header className="mobile-web-topbar" role="banner">
        {onToggleSidebar ? <button
          type="button"
          className="mobile-web-icon-btn"
          aria-label={zh ? "打开侧栏" : "Open sidebar"}
          aria-controls="cw-sidebar"
          aria-expanded={sidebarOpen}
          onClick={onToggleSidebar}
        >
          <Icon name="menu" />
        </button> : null}
        <div className="mobile-web-title">
          <strong>{title}</strong>
          <div className="mobile-web-subline">
            <div className="mobile-web-env"><ExecutionTargetPicker displayOnly /></div>
            {status ? (
              <span className={`mobile-web-status is-${status.tone}`}><i aria-hidden="true" />{status.label}</span>
            ) : null}
          </div>
        </div>

        <button
          type="button"
          className={`mobile-web-icon-btn${panelOpen ? " is-active" : ""}`}
          aria-label={zh ? "打开工具" : "Open tools"}
          aria-haspopup="dialog"
          aria-expanded={sheet === "tools"}
          onClick={() => setSheet(sheet === "tools" ? null : "tools")}
        >
          <Icon name="wrench" />
        </button>
        <button
          type="button"
          className="mobile-web-icon-btn"
          aria-label={zh ? "更多" : "More"}
          aria-haspopup="dialog"
          aria-expanded={sheet === "more"}
          onClick={() => setSheet(sheet === "more" ? null : "more")}
        >
          <Icon name="more" />
        </button>
      </header>

      {panelOpen ? (
        <button
          type="button"
          className="mobile-web-panel-close"
          aria-label={zh ? "关闭工具面板" : "Close tool panel"}
          onClick={onClosePanel}
        >
          <Icon name="x" />
        </button>
      ) : null}

      {sheet !== null ? (
        <>
          <button
            type="button"
            className="mobile-web-sheet-backdrop"
            aria-label={zh ? "关闭面板" : "Close sheet"}
            onClick={() => setSheet(null)}
          />
          <section className="mobile-web-sheet" role="dialog" aria-modal="true" aria-label={sheet === "tools" ? (zh ? "工具" : "Tools") : (zh ? "更多" : "More")}>
            <div className="mobile-web-sheet-grip" aria-hidden="true" />
            <header className="mobile-web-sheet-head">
              {sheet === "more" ? (
                <button type="button" className="mobile-web-icon-btn" aria-label={zh ? "返回工具" : "Back to tools"} onClick={() => setSheet("tools")}>
                  <Icon name="chevron-l" />
                </button>
              ) : null}
              <h2>{sheet === "tools" ? (zh ? "工具" : "Tools") : (zh ? "更多" : "More")}</h2>
              <button type="button" className="mobile-web-icon-btn" aria-label={zh ? "关闭" : "Close"} onClick={() => setSheet(null)}>
                <Icon name="x" />
              </button>
            </header>
            {sheet === "tools" ? (
              <div className="mobile-web-sheet-body">
                {primary.length > 0 ? (
                  <>
                    <div className="mobile-web-sheet-label">{zh ? "常用" : "Common"}</div>
                    <div className="mobile-web-tool-grid">
                      {primary.map(definition => (
                        <button key={definition.id} type="button" className="mobile-web-tool-tile" onClick={() => openTool(definition.id)}>
                          <span className="mobile-web-tool-icon"><Icon name={definition.icon} /></span>
                          <span className="mobile-web-tool-name">{definition.menuTitle ?? definition.title}</span>
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}
                {rest.length > 0 ? (
                  <>
                    <div className="mobile-web-sheet-label">{zh ? "全部工具" : "All tools"}</div>
                    <div className="mobile-web-tool-grid">
                      {rest.map(definition => (
                        <button key={definition.id} type="button" className="mobile-web-tool-tile" onClick={() => openTool(definition.id)}>
                          <span className="mobile-web-tool-icon"><Icon name={definition.icon} /></span>
                          <span className="mobile-web-tool-name">{definition.menuTitle ?? definition.title}</span>
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}
              </div>
            ) : (
              <div className="mobile-web-sheet-body">
                <div className="mobile-web-sheet-label">{zh ? "用量" : "Usage"}</div>
                <div className="mobile-web-more-list">
                  {usageItems.map(item => (
                    <button key={item.label} type="button" className="mobile-web-more-row" onClick={item.run}>
                      <span className="mobile-web-tool-icon"><Icon name={item.icon} /></span>
                      <span>{item.label}</span>
                      <Icon name="chevron-r" extra="sm" />
                    </button>
                  ))}
                </div>
                <div className="mobile-web-more-list">
                  {moreItems.map(item => (
                    <button key={item.label} type="button" className="mobile-web-more-row" onClick={item.run}>
                      <span className="mobile-web-tool-icon"><Icon name={item.icon} /></span>
                      <span>{item.label}</span>
                      <Icon name="chevron-r" extra="sm" />
                    </button>
                  ))}
                  <button type="button" className="mobile-web-more-row" onClick={() => setSheet("tools")}>
                    <span className="mobile-web-tool-icon"><Icon name="wrench" /></span>
                    <span>{zh ? "全部工具面板" : "All tool panels"}</span>
                    <Icon name="chevron-r" extra="sm" />
                  </button>
                </div>
              </div>
            )}
          </section>
        </>
      ) : null}
    </>
  );
}
