/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { SshHostKeyRequest } from "../../../desktop/src/remote/shared";
import { I18nProvider } from "../i18n";
import { SshHostKeyDialog } from "./SshHostKeyDialog";

beforeAll(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); },
    close(this: HTMLDialogElement) { this.removeAttribute("open"); },
  });
});
afterEach(cleanup);

const request: SshHostKeyRequest = {
  token: "token-1", id: "p", name: "dev-box", account: "ubuntu@example.invalid",
  keys: [{ host: "[example.invalid]:2222", type: "ssh-ed25519", fingerprint: "SHA256:abc123" }],
};

it("shows the account and SHA-256 fingerprint and confirms trust", () => {
  const onConfirm = vi.fn(), onCancel = vi.fn();
  render(<I18nProvider forcedLanguage="zh"><SshHostKeyDialog request={request} onConfirm={onConfirm} onCancel={onCancel} /></I18nProvider>);
  expect(screen.getByText("确认 SSH 主机密钥")).toBeTruthy();
  expect(screen.getByText("ubuntu@example.invalid")).toBeTruthy();
  expect(screen.getByText("SHA256:abc123")).toBeTruthy();
  fireEvent.click(screen.getByText("信任并连接"));
  expect(onConfirm).toHaveBeenCalledTimes(1);
  expect(onCancel).not.toHaveBeenCalled();
});

it("renders in English and cancels without trusting", () => {
  const onConfirm = vi.fn(), onCancel = vi.fn();
  render(<I18nProvider forcedLanguage="en"><SshHostKeyDialog request={request} onConfirm={onConfirm} onCancel={onCancel} /></I18nProvider>);
  expect(screen.getByText("Confirm SSH host key")).toBeTruthy();
  expect(screen.getByText("SHA256:abc123")).toBeTruthy();
  fireEvent.click(screen.getByText("Cancel"));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onConfirm).not.toHaveBeenCalled();
});
