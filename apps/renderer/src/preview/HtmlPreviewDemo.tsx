import { useState } from "react";
import { useI18n } from "../i18n";

export function PreviewHtmlDemo() {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [count, setCount] = useState(0);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  return (
    <div className={`html-demo-page is-${theme}`}>
      <header className="html-demo-header">
        <span className="html-demo-mark">HTML</span>
        <strong>{zh ? "交互式页面演示" : "Interactive page demo"}</strong>
        <button type="button" className="html-demo-ghost" onClick={() => setTheme(current => current === "light" ? "dark" : "light")}>
          {zh ? (theme === "light" ? "切换深色" : "切换浅色") : (theme === "light" ? "Dark preview" : "Light preview")}
        </button>
      </header>
      <main className="html-demo-main">
        <p className="html-demo-kicker">{zh ? "演示 HTML 预览" : "HTML preview demo"}</p>
        <h1>{zh ? "直接在文件窗口中运行网页" : "Run a page right inside the file window"}</h1>
        <p className="html-demo-copy">
          {zh
            ? "工作区中的真实 HTML 会在这里渲染；点击按钮、输入内容或修改样式后，无需保存即可看到变化。"
            : "A real HTML file from the workspace renders here; interact with buttons, edit the source, and see changes without saving."}
        </p>
        <div className="html-demo-actions">
          <button type="button" className="html-demo-button" onClick={() => setCount(value => value + 1)}>
            {zh ? "点击测试交互" : "Click to test interaction"}
          </button>
          <span role="status">{zh ? `已点击 ${count} 次` : `Clicked ${count} times`}</span>
        </div>
        <div className="html-demo-cards">
          <section>
            <span>{zh ? "隔离沙箱" : "Isolated sandbox"}</span>
            <strong>{zh ? "默认禁止联网" : "No network by default"}</strong>
          </section>
          <section>
            <span>{zh ? "实时更新" : "Live update"}</span>
            <strong>{zh ? "未保存也能预览" : "Preview unsaved drafts"}</strong>
          </section>
          <section>
            <span>{zh ? "本地资源" : "Local assets"}</span>
            <strong>{zh ? "复用工作区文件" : "Reads workspace files"}</strong>
          </section>
        </div>
      </main>
    </div>
  );
}
