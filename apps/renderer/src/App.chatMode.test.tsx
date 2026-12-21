import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CHAT_WORKSPACE_ID, type SessionHistoryEntry } from "@omp-studio/client-contract";
import { __resetComposerDraftBooksForTests } from "./composer/draftStore";
import { __resetAppSettingsForTests, updateAppSettings } from "./settings/appSettings";
import { closeConversationTestClients, host, mount } from "./test/conversationHost";
import { updateControlState } from "./web/controlState";

vi.mock("./TerminalPane", () => ({ TerminalPane: () => null }));
vi.setConfig({ testTimeout: 25_000 });

afterEach(async () => {
  cleanup();
  await closeConversationTestClients();
  __resetComposerDraftBooksForTests();
  localStorage.clear();
  sessionStorage.clear();
  __resetAppSettingsForTests(null);
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const currentEditor = () => document.querySelector<HTMLElement>(".cw-main-conversation #composerInput")!;
const directory = () => within(document.querySelector<HTMLElement>("#projectList")!);

function typeMessage(text: string): void {
  const editor = currentEditor();
  editor.focus();
  editor.textContent = text;
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  fireEvent.input(editor);
}

it("collapses the mobile composer after sending from the expanded input", async () => {
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(390);
  const h = host();
  await mount(h.client, { preview: true, mobile: true, language: "zh" });
  const composer = document.querySelector<HTMLElement>("#composer")!;
  await waitFor(() => expect(composer.classList.contains("mobile-reading-collapsed")).toBe(true));
  fireEvent.click(composer.querySelector(".composer-placeholder-card")!);
  await waitFor(() => expect(composer.classList.contains("mobile-reading-collapsed")).toBe(false));
  typeMessage("hello mobile");
  fireEvent.click(within(composer).getByRole("button", { name: "发送" }));
  await waitFor(() => expect(composer.classList.contains("mobile-reading-collapsed")).toBe(true));
  expect(currentEditor().textContent).toBe("");
  // Restoring focus to the editor after send must not reopen the folded composer.
  currentEditor().focus();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(composer.classList.contains("mobile-reading-collapsed")).toBe(true);
});

it.each([false, true])("keeps a bilingual Chat draft while switching its workspace (preview=%s)", async preview => {
  const h = host();
  h.setWorkspaces({ chatWorkspaceId: CHAT_WORKSPACE_ID, activeWorkspaceId: h.workspaceId,
    workspaces: [{ workspaceId: h.workspaceId, name: "Notebook", active: true, lastOpenedAt: "2026-12-01" }] });
  await mount(h.client, { preview, marks: false, language: "zh" });
  const list = directory();
  await list.findByRole("button", { name: "开始纯对话" });
  const chatSection = list.getByRole("region", { name: "纯对话" });
  const projects = list.getByRole("region", { name: "项目与对话" });
  expect(chatSection.nextElementSibling).toBe(projects);
  expect(within(projects).queryByRole("button", { name: "开始纯对话" })).toBeNull();
  fireEvent.click(list.getByRole("button", { name: "开始纯对话" }));
  await waitFor(() => expect(document.querySelector(".dock-left-cards")).toBeNull());
  await waitFor(() => expect(currentEditor()).toBeTruthy());
  // Chat keeps the bottom-bar reveal in the same place as Agent.
  expect(document.querySelector(".bp-reveal")).not.toBeNull();
  expect(document.querySelector(".tb-browser-reopen")).toBeNull();
  const bar = within(document.querySelector<HTMLElement>(".cw-main-conversation .composer-bar")!);
  fireEvent.click(bar.getByRole("button", { name: "更多功能" }));
  const tools = within(bar.getByRole("menu"));
  expect(tools.getAllByRole("menuitem").map(item => item.textContent)).toEqual(["附件 / 图片", "@ 引用", "指令"]);
  fireEvent.click(tools.getByRole("menuitem", { name: "@ 引用" }));
  expect(await screen.findByRole("tab", { name: "秘密" })).toBeTruthy();
  const editor = currentEditor();
  fireEvent.keyDown(editor, { key: "Escape" });
  editor.focus();
  editor.textContent = "Keep this idea";
  fireEvent.input(editor);
  for (const language of ["en", "zh"] as const) {
    act(() => updateAppSettings({ language }));
    await list.findByRole("button", { name: language === "en" ? "Start a chat" : "开始纯对话" });
    expect(document.querySelector(".topbar .tb-crumb .chip")?.textContent).toBe(language === "en" ? "Chat" : "纯对话");
    expect(currentEditor().textContent).toContain("Keep this idea");
    if (language === "en") {
      const more = document.querySelector<HTMLButtonElement>(".topbar .tb-overflow > button")!;
      fireEvent.click(more);
      const menu = within(await screen.findByRole("menu", { name: "More" }));
      expect(menu.getByRole("menuitem", { name: "History" })).toBeTruthy();
      expect(menu.queryByRole("menuitem", { name: /^(Agent Hub|Terminal|Changes|Git)$/i })).toBeNull();
      fireEvent.click(more);
    }
  }
  // A mode tab moves the draft, not the reader's place in either directory.
  const chatFolder = list.getByRole("button", { name: "纯对话", expanded: true });
  fireEvent.click(chatFolder);
  const projectFolder = projects.querySelector<HTMLButtonElement>(".project-head[aria-expanded='true']")!;
  fireEvent.click(projectFolder);
  const speedButton = () => document.querySelector(".cw-main-conversation .composer-bar :is(.composer-speed-tool > summary, .composer-tier > button)");
  const originalSpeedButton = speedButton();
  expect(originalSpeedButton).not.toBeNull();
  for (const kind of ["Agent", "Chat"]) {
    fireEvent.click(await screen.findByRole("tab", { name: new RegExp(kind, "i") }));
    await waitFor(() => expect(!!document.querySelector(".dock-left-cards")).toBe(kind === "Agent"));
    expect(chatFolder.getAttribute("aria-expanded")).toBe("false");
    expect(projectFolder.getAttribute("aria-expanded")).toBe("false");
    expect(speedButton()).toBe(originalSpeedButton);
    expect(currentEditor().textContent).toContain("Keep this idea");
  }
  expect(h.calls.some(call => call.name === "session.create" || call.name === "workspace.open")).toBe(false);
});

it("loads existing Chats on startup without opening a code project", async () => {
  const h = host();
  h.setWorkspaces({ chatWorkspaceId: CHAT_WORKSPACE_ID, workspaces: [] });
  const saved: SessionHistoryEntry = {
    historyId: "hist-writing" as SessionHistoryEntry["historyId"],
    threadId: "thread-writing" as SessionHistoryEntry["threadId"],
    sessionId: "session-writing" as NonNullable<SessionHistoryEntry["sessionId"]>,
    environmentId: "local" as SessionHistoryEntry["environmentId"],
    title: "Writing journal", sessionKind: "chat", startedAt: "2026-12-01", lastActiveAt: "2026-12-02",
    messageCount: 2, status: "active",
  };
  h.setHistory({ total: 1, entries: [saved] });
  h.setNamedSecrets(["writing-key"]);
  await mount(h.client);
  const chat = within(await directory().findByRole("region", { name: "Chat" }));
  expect(chat.getByRole("button", { name: "Chat", expanded: true })).toBeTruthy();
  fireEvent.click(await chat.findByRole("button", { name: /^Writing journal/ }));
  await waitFor(() => expect(document.querySelector(".topbar .tb-crumb .chip")?.textContent).toBe("Chat"));
  expect(h.secretMetaReads).toEqual([]);
  await waitFor(() => expect(currentEditor()).toBeTruthy());
  typeMessage("@s:");
  expect(await screen.findByRole("option", { name: /@s:writing-key/ })).toBeTruthy();
  expect(h.secretMetaReads).toContainEqual({ sessionId: saved.sessionId, optIn: true });
  expect(h.calls.some(call => call.name === "workspace.open" || call.name === "session.create")).toBe(false);
});

it("creates a Chat on first send with no code projects and lists only its secret metadata", async () => {
  const h = host();
  h.setWorkspaces({ chatWorkspaceId: CHAT_WORKSPACE_ID, workspaces: [] });
  h.setNamedSecrets(["example-key"]);
  await mount(h.client);
  const list = directory();
  fireEvent.click(await list.findByRole("button", { name: "Start a chat" }));
  await waitFor(() => expect(currentEditor()).toBeTruthy());
  typeMessage("@s:");
  expect(await screen.findByText("Connect an active session to reference named secrets with @s:.")).toBeTruthy();
  expect(h.secretMetaReads).toEqual([]);
  fireEvent.keyDown(currentEditor(), { key: "Escape" });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value(this: HTMLDialogElement) { this.open = true; },
  });
  fireEvent.click(screen.getByRole("button", { name: "System prompt" }));
  fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
  fireEvent.change(screen.getByLabelText("System prompt", { selector: "textarea" }), { target: { value: "Answer in verse." } });
  fireEvent.click(screen.getByText("Save settings"));
  typeMessage("What is a sonnet?");
  fireEvent.keyDown(currentEditor(), { key: "Enter", code: "Enter" });
  await waitFor(() => expect(h.calls.find(call => call.name === "conversation.submit")?.input).toMatchObject({
    workspaceId: CHAT_WORKSPACE_ID,
    create: { sessionKind: "chat", chatSystemPrompt: { mode: "custom", text: "Answer in verse." } },
    prompt: { text: "What is a sonnet?" },
  }));
  await screen.findByText("Fixture response");
  expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1);
  expect(h.calls.some(call => ["session.create", "core.prompt", "permissions.mode.set", "workspace.open"].includes(call.name))).toBe(false);
  const sessionId = "chosen-session-1";
  typeMessage("@s:example");
  const namedSecret = await screen.findByRole("option", { name: /@s:example-key/ });
  expect(h.secretMetaReads).toContainEqual({ sessionId, optIn: true });
  fireEvent.mouseDown(namedSecret);
  expect(currentEditor().querySelector(".cm-chip-secret")?.textContent).toContain("example-key");

  const chat = within(directory().getByRole("region", { name: "Chat" }));
  const row = await chat.findByRole("button", { name: "What is a sonnet?" });
  fireEvent.contextMenu(row);
  const menu = within(await screen.findByRole("menu"));
  expect(menu.getByRole("menuitem", { name: "Continue in a project…" })).toBeTruthy();
  expect(menu.queryByRole("menuitem", { name: /Handoff/i })).toBeNull();
  fireEvent.click(menu.getByRole("menuitem", { name: "Rename Thread" }));
  const rename = await screen.findByRole("dialog", { name: "Rename Thread" });
  fireEvent.change(within(rename).getByRole("textbox"), { target: { value: "Reading poetry" } });
  fireEvent.click(within(rename).getByRole("button", { name: "Rename" }));
  expect(await screen.findByText('Renamed to "Reading poetry"')).toBeTruthy();
});

it("continues a preview Chat in a selected project without touching the Host", async () => {
  const show = vi.fn(function(this: HTMLDialogElement) { this.open = true; });
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value: show },
    close: { configurable: true, value: function(this: HTMLDialogElement) { this.open = false; } },
  });
  const h = host();
  await mount(h.client, { preview: true, marks: false });
  const list = directory();
  const topic = await list.findByRole("button", { name: /An invitation to the book club/ });
  fireEvent.click(topic);
  fireEvent.click(await screen.findByRole("button", { name: "System prompt locked" }));
  const prompt = await screen.findByRole("dialog", { name: "System prompt locked" });
  for (const language of ["zh", "en"] as const) {
    act(() => updateAppSettings({ language }));
    await waitFor(() => expect((within(prompt).getByRole("textbox") as HTMLTextAreaElement).value).toContain(
      language === "zh" ? "用亲切、准确的语气写作" : "Write with warmth and precision",
    ));
  }
  fireEvent.click(within(prompt).getByRole("button", { name: "Close" }));
  fireEvent.contextMenu(await list.findByRole("button", { name: /An invitation to the book club/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Continue in a project…" }));
  const dialog = await screen.findByRole("dialog", { name: "Continue in a project…" });
  expect(show).toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("radio", { name: /pi-web \(upstream\)/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: /Fork/ }));
  await waitFor(() => expect(document.querySelector(".crumb-project-label")?.textContent).toContain("pi-web (upstream)"));
  expect(h.calls.some(call => call.name === "session.fork" || call.name === "workspace.open")).toBe(false);
});

it("shows a not-in-control notice when Check delivery is clicked without workbench control", async () => {
  const h = host();
  h.setWorkspaces({ chatWorkspaceId: CHAT_WORKSPACE_ID, workspaces: [] });
  const saved: SessionHistoryEntry = {
    historyId: "hist-uncertain" as SessionHistoryEntry["historyId"],
    threadId: "thread-uncertain" as SessionHistoryEntry["threadId"],
    sessionId: "session-uncertain" as NonNullable<SessionHistoryEntry["sessionId"]>,
    environmentId: "local" as SessionHistoryEntry["environmentId"],
    title: "Uncertain delivery", sessionKind: "chat", startedAt: "2026-12-01", lastActiveAt: "2026-12-02",
    messageCount: 2, status: "active",
  };
  h.setHistory({ total: 1, entries: [saved] });
  h.setOutbox([{ id: "uncertain-1", workspaceId: CHAT_WORKSPACE_ID, sessionId: saved.sessionId!, phase: "unknown" }]);
  await mount(h.client);
  const chat = within(await directory().findByRole("region", { name: "Chat" }));
  fireEvent.click(await chat.findByRole("button", { name: /Uncertain delivery/ }));
  await waitFor(() => expect(document.querySelector(".topbar .tb-crumb .chip")?.textContent).toBe("Chat"));
  await waitFor(() => expect(currentEditor()).toBeTruthy());
  try {
    act(() => updateControlState({ version: "" }, "other-device"));
    await waitFor(() => expect(document.querySelector(".prompt-recovery-actions")).toBeTruthy());
    fireEvent.click([...document.querySelectorAll<HTMLButtonElement>(".prompt-recovery-actions button")].find(button => button.textContent === "Check delivery")!);
    expect(await screen.findByText("Not in control. Take control of the workbench before continuing.")).toBeTruthy();
    expect(document.querySelector("#composer .composer-notice")?.textContent).toContain("Not in control. Take control of the workbench before continuing.");
    expect(h.calls.some(call => call.name === "conversation.outbox.control")).toBe(false);
  } finally {
    act(() => updateControlState({ version: "", owner: { id: "restore", name: "restore" } }, "restore"));
  }
});

it("shows a not-in-control notice instead of submitting when quick-send is clicked without workbench control", async () => {
  const h = host();
  h.setWorkspaces({ chatWorkspaceId: CHAT_WORKSPACE_ID, workspaces: [] });
  await mount(h.client);
  fireEvent.click(await directory().findByRole("button", { name: "Start a chat" }));
  await waitFor(() => expect(currentEditor()).toBeTruthy());
  try {
    act(() => {
      updateAppSettings({ quickSendPhrases: ["继续"] });
      updateControlState({ version: "" }, "other-device");
    });
    const quick = await screen.findByRole("button", { name: "Quick send: 继续" });
    expect((quick as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(quick);
    expect(await screen.findByText("Not in control. Take control of the workbench before sending.")).toBeTruthy();
    expect(document.querySelector("#composer .composer-notice")?.textContent).toContain("Not in control. Take control of the workbench before sending.");
    expect(document.querySelector(".toast-wrap .toast")).toBeNull();
    expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(0);
  } finally {
    act(() => updateControlState({ version: "", owner: { id: "restore", name: "restore" } }, "restore"));
  }
});

it("sends a quick-send phrase directly without clearing the draft", async () => {
  const h = host();
  h.setWorkspaces({ chatWorkspaceId: CHAT_WORKSPACE_ID, workspaces: [] });
  await mount(h.client);
  fireEvent.click(await directory().findByRole("button", { name: "Start a chat" }));
  await waitFor(() => expect(currentEditor()).toBeTruthy());
  act(() => updateAppSettings({ quickSendPhrases: ["继续"] }));
  typeMessage("Hello");
  fireEvent.keyDown(currentEditor(), { key: "Enter", code: "Enter" });
  await waitFor(() => expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(1));
  await screen.findByText("Fixture response");
  typeMessage("Keep this draft");
  const quick = await screen.findByRole("button", { name: "Quick send: 继续" });
  expect((quick as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(quick);
  await waitFor(() => expect(h.calls.filter(call => call.name === "conversation.submit")).toHaveLength(2));
  expect(h.calls.filter(call => call.name === "conversation.submit")[1]?.input).toMatchObject({ prompt: { text: "继续" } });
  await waitFor(() => expect(currentEditor().textContent).toContain("Keep this draft"));
});
