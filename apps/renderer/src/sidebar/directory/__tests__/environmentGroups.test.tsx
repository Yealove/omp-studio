/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { WorkspaceId } from "@omp-studio/client-contract";
import { entry } from "./fixture";
import { mountSidebar } from "./sidebarFixture";

afterEach(() => { cleanup(); });

const remoteWorkspaceId = "remote-project" as WorkspaceId;
const sshWorkspaceId = "dev-box-project" as WorkspaceId;

it("groups projects under each connected environment and toggles peer threads", async () => {
  const view = await mountSidebar({
    environments: [{
      id: "wsl", kind: "wsl", name: "Ubuntu-26.04", connected: true,
      workspaceId: remoteWorkspaceId, workspaceName: "remote-project", entries: [entry("Remote chat")],
    }],
  });
  const headers = await waitFor(() => {
    const rows = [...document.querySelectorAll(".sb-env-group-head")];
    expect(rows.length).toBeGreaterThanOrEqual(2);
    return rows;
  });
  expect(headers.some(row => row.textContent?.includes("WSL · Ubuntu-26.04"))).toBe(true);
  expect(headers.some(row => row.textContent?.includes("此计算机"))).toBe(true);

  const project = (await screen.findByText("remote-project")).closest("button")!;
  await waitFor(() => expect(project.getAttribute("aria-expanded")).toBe("true"));
  expect(await screen.findByRole("button", { name: /Remote chat/ })).toBeTruthy();
  fireEvent.click(project);
  await waitFor(() => expect(project.getAttribute("aria-expanded")).toBe("false"));
  await waitFor(() => expect(screen.queryByRole("button", { name: /Remote chat/ })).toBeNull());
  fireEvent.click(project);
  expect(await screen.findByRole("button", { name: /Remote chat/ })).toBeTruthy();
  view.unmount();
});

it("lists saved environments with a red dot when disconnected and does not query them", async () => {
  const view = await mountSidebar({
    environments: [
      { id: "wsl", kind: "wsl", name: "Ubuntu-26.04", connected: true,
        workspaceId: remoteWorkspaceId, workspaceName: "remote-project" },
      { id: "ssh", kind: "ssh", name: "dev-box", connected: false,
        workspaceId: sshWorkspaceId, workspaceName: "dev-box-project" },
    ],
  });
  const offline = (await screen.findByText("SSH · dev-box")).closest(".sb-env-group-head")!;
  expect(offline.querySelector(".dot.red")).toBeTruthy();
  const online = (await screen.findByText("WSL · Ubuntu-26.04")).closest(".sb-env-group-head")!;
  expect(online.querySelector(".dot.green")).toBeTruthy();
  expect(await screen.findByText("dev-box-project")).toBeTruthy();
  expect(view.remoteServers.get("ssh")?.index).not.toHaveBeenCalled();
  view.unmount();
});
