import type { WorkspaceListReadModel, WorkspaceRecord } from "@omp-studio/client-contract";
import { applyStoredOrder } from "./orderMemory";

/**
 * Sidebar project-tree order.
 *
 * `projects.list` arrives sorted by `lastOpenedAt` descending, which is the
 * right order for the home page's "recently opened" cards but wrong for a
 * navigation tree: opening a project refreshes its timestamp, so every switch
 * would reshuffle the rows under the pointer. Projects therefore follow the
 * user's arranged order (one list per execution target); projects the user has
 * not arranged yet keep the stable display-name order with the opaque workspace
 * id as the tiebreaker, so equal names still land in a fixed order.
 *
 * Returns a new array; the input model is never mutated.
 */
export function sidebarProjectOrder(
  model: WorkspaceListReadModel | undefined,
  order: ReadonlyArray<string> = [],
): ReadonlyArray<WorkspaceRecord> {
  if (model === undefined) return [];
  const byName = [...model.workspaces].sort(
    (left, right) =>
      left.name.localeCompare(right.name) || left.workspaceId.localeCompare(right.workspaceId),
  );
  return applyStoredOrder(byName, order, (workspace) => workspace.workspaceId);
}
