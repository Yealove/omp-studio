import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { DEFAULT_APP_SETTINGS, type AppSettings } from "./appSettings";
import { QuickSendSettings } from "./QuickSendSettings";
import type { SettingsCtl } from "./tabs";

afterEach(() => { cleanup(); });

function ctl(app: AppSettings): SettingsCtl {
  return {
    preview: false,
    app,
    updateApp: vi.fn(),
    resetApp: vi.fn(),
    approvalMode: undefined,
    setApprovalMode: vi.fn(),
  };
}

it("shows the localized default phrase and saves edits; reset clears user data", () => {
  const defaults = ctl(DEFAULT_APP_SETTINGS);
  const { rerender } = render(<I18nProvider forcedLanguage="en"><QuickSendSettings ctl={defaults} /></I18nProvider>);
  expect((screen.getByRole("textbox", { name: "Quick send 1" }) as HTMLInputElement).value).toBe("Continue");
  expect(screen.queryByRole("button", { name: "Reset to default" })).toBeNull();

  fireEvent.change(screen.getByRole("textbox", { name: "Quick send 1" }), { target: { value: "Go on" } });
  expect(defaults.updateApp).toHaveBeenCalledWith({ quickSendPhrases: ["Go on"] });

  const custom = ctl({ ...DEFAULT_APP_SETTINGS, quickSendPhrases: ["继续", "确认"] });
  rerender(<I18nProvider forcedLanguage="en"><QuickSendSettings ctl={custom} /></I18nProvider>);
  expect((screen.getByRole("textbox", { name: "Quick send 1" }) as HTMLInputElement).value).toBe("继续");
  fireEvent.click(screen.getByRole("button", { name: "Add quick send" }));
  expect(custom.updateApp).toHaveBeenCalledWith({ quickSendPhrases: ["继续", "确认", ""] });
  fireEvent.click(screen.getByRole("button", { name: "Remove quick send 1" }));
  expect(custom.updateApp).toHaveBeenCalledWith({ quickSendPhrases: ["确认"] });
  fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
  expect(custom.resetApp).toHaveBeenCalledWith(["quickSendPhrases"]);
});

it("reorders phrases with the per-row move buttons", () => {
  const app = ctl({ ...DEFAULT_APP_SETTINGS, quickSendPhrases: ["继续", "确认", "稍等"] });
  render(<I18nProvider forcedLanguage="en"><QuickSendSettings ctl={app} /></I18nProvider>);

  expect((screen.getByRole("button", { name: "Move quick send up 1" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Move quick send down 3" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Move quick send down 1" }));
  expect(app.updateApp).toHaveBeenLastCalledWith({ quickSendPhrases: ["确认", "继续", "稍等"] });

  fireEvent.click(screen.getByRole("button", { name: "Move quick send up 3" }));
  expect(app.updateApp).toHaveBeenLastCalledWith({ quickSendPhrases: ["继续", "稍等", "确认"] });
});
