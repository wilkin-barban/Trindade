import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../i18n/config";

/**
 * Deleting a worker, against the history contract of .
 *
 * A worker with history is refused before the attempt -- the button is disabled and says why -- and a
 * refusal that still arrives (the list was stale) is shown with the counts the server answered, not
 * with the generic in-use sentence. A worker without history deletes exactly as before.
 */
const mocks = vi.hoisted(() => {
  class ApiClientError extends Error {
    status: number;
    code?: string;
    body?: unknown;
    historyCounts?: { reports: number; massa_launches: number; salida_movements: number; total: number };
    constructor(status: number, message: string, details?: unknown, code?: string, body?: unknown) {
      super(message);
      this.name = "ApiClientError";
      this.status = status;
      this.code = code;
      this.body = body;
      const raw = (body as { history_counts?: { reports: number; massa_launches: number; salida_movements: number; total: number } } | undefined)?.history_counts;
      if (raw) this.historyCounts = raw;
      void details;
    }
  }
  return {
    user: { id: 1, username: "admin", role: "Administrador" },
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    del: vi.fn(),
    ApiClientError,
  };
});
vi.mock("../../contexts/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, logout: vi.fn() }) }));
vi.mock("../../api/client", () => ({
  api: mocks,
  ApiClientError: mocks.ApiClientError,
  markPasswordChangedNotice: vi.fn(),
}));
import { AdminDashboard } from "./AdminDashboard";

const counts = { reports: 1, massa_launches: 6, salida_movements: 2, total: 9 };
const noCounts = { reports: 0, massa_launches: 0, salida_movements: 0, total: 0 };

function usersWith(staleHistory: boolean) {
  return {
    users: [
      { id: 1, username: "admin", display_name: "Admin", role_id: 1, is_active: 1, has_history: false, history_counts: noCounts },
      {
        id: 2,
        username: "com-historia",
        display_name: "Com História",
        role_id: 2,
        is_active: 1,
        has_history: staleHistory,
        history_counts: staleHistory ? counts : noCounts,
      },
      { id: 3, username: "sem-historia", display_name: "Sem História", role_id: 2, is_active: 0, has_history: false, history_counts: noCounts },
    ],
  };
}

beforeEach(async () => {
  await i18n.changeLanguage("pt-BR");
  window.history.replaceState({}, "", "?tab=workers");
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(usersWith(true));
  mocks.post.mockResolvedValue({});
  mocks.patch.mockResolvedValue({});
  mocks.del.mockResolvedValue(undefined);
});

it("disables Excluir with the deactivate-first reason for an active worker with history, without any DELETE", async () => {
  render(<AdminDashboard />);
  const button = await screen.findByTestId("admin-worker-delete-2");
  expect(button).toBeDisabled();
  expect(screen.getByTestId("admin-worker-delete-disabled-reason-2").textContent).toContain(
    "desative primeiro",
  );
  // The deactivate action stays available for that same worker.
  expect(screen.getByRole("button", { name: "Desativar" })).toBeEnabled();
  fireEvent.click(button);
  expect(mocks.del).not.toHaveBeenCalled();
  // No confirmation dialog opened either.
  expect(screen.queryByText("Excluir permanentemente")).toBeNull();
});

it("shows the counts the server answered when the deletion is refused with USER_HAS_HISTORY", async () => {
  // The list said no history (stale); the server counts at deletion time and refuses with the truth.
  mocks.get.mockResolvedValue(usersWith(false));
  mocks.del.mockRejectedValue(
    new mocks.ApiClientError(400, "recusado", undefined, "USER_HAS_HISTORY", {
      error: "recusado",
      code: "USER_HAS_HISTORY",
      history_counts: counts,
    }),
  );
  render(<AdminDashboard />);
  const button = await screen.findByTestId("admin-worker-delete-2");
  expect(button).toBeEnabled();
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole("button", { name: "Excluir permanentemente" }));
  await waitFor(() => expect(mocks.del).toHaveBeenCalledWith("/admin/users/2"));
  const message = await screen.findByText(/Não é possível excluir: possui/);
  expect(message.textContent).toContain("6 lançamentos de massas");
  expect(message.textContent).toContain("1 relatório");
  expect(message.textContent).toContain("2 saídas");
  expect(message.textContent).toContain("Desative o usuário ou use a exclusão definitiva.");
  expect(screen.queryByText(/está em uso/)).toBeNull();
});

it("keeps the generic constraint message for another 400", async () => {
  mocks.get.mockResolvedValue(usersWith(false));
  mocks.del.mockRejectedValue(new mocks.ApiClientError(400, "em uso", undefined, "SOME_OTHER_CODE", { error: "em uso" }));
  render(<AdminDashboard />);
  fireEvent.click(await screen.findByTestId("admin-worker-delete-2"));
  fireEvent.click(await screen.findByRole("button", { name: "Excluir permanentemente" }));
  expect(await screen.findByText(/Não é possível excluir este item porque está em uso/)).toBeInTheDocument();
});

it("deletes a worker without history through the usual confirmation flow", async () => {
  render(<AdminDashboard />);
  const button = await screen.findByTestId("admin-worker-delete-3");
  expect(button).toBeEnabled();
  expect(screen.queryByTestId("admin-worker-delete-disabled-reason-3")).toBeNull();
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole("button", { name: "Excluir permanentemente" }));
  await waitFor(() => expect(mocks.del).toHaveBeenCalledWith("/admin/users/3"));
  expect(await screen.findByText("Item excluído com sucesso")).toBeInTheDocument();
});
