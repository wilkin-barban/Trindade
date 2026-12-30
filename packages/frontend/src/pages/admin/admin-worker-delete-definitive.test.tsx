import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../i18n/config";

/**
 * Exclusión definitiva (PR4) en la web: el trabajador INACTIVO con historia
 * ofrece «Excluir definitivamente» con su propio diálogo (resumen por tipo
 * e irreversibilidad) y llama a `DELETE /admin/users/:id/definitive`. El
 * activo con historia sigue bloqueado con el motivo del PR2 y el inactivo
 * sin historia usa la exclusión normal.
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

function usersFixture() {
  return {
    users: [
      { id: 1, username: "admin", display_name: "Admin", role_id: 1, is_active: 1, has_history: false, history_counts: noCounts },
      { id: 2, username: "inativo-historia", display_name: "Inativo História", role_id: 2, is_active: 0, has_history: true, history_counts: counts },
      { id: 3, username: "inativo-sem", display_name: "Inativo Sem", role_id: 2, is_active: 0, has_history: false, history_counts: noCounts },
      { id: 4, username: "ativo-historia", display_name: "Ativo História", role_id: 2, is_active: 1, has_history: true, history_counts: counts },
    ],
  };
}

beforeEach(async () => {
  await i18n.changeLanguage("pt-BR");
  window.history.replaceState({}, "", "?tab=workers");
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(usersFixture());
  mocks.post.mockResolvedValue({});
  mocks.patch.mockResolvedValue({});
  mocks.del.mockResolvedValue(undefined);
});

it("inactivo con historia: botón definitivo habilitado y diálogo con el resumen por tipo", async () => {
  render(<AdminDashboard />);
  const button = await screen.findByTestId("admin-worker-delete-definitive-2");
  expect(button).toBeEnabled();
  expect(button.textContent).toContain("Excluir definitivamente");
  // El botón de exclusión normal no se ofrece para este trabajador.
  expect(screen.queryByTestId("admin-worker-delete-2")).toBeNull();

  fireEvent.click(button);
  const dialog = await screen.findByTestId("admin-worker-delete-definitive-dialog");
  expect(dialog.textContent).toContain("6 lançamentos de massas");
  expect(dialog.textContent).toContain("1 relatório");
  expect(dialog.textContent).toContain("2 saídas");
  expect(dialog.textContent).toContain("ficarão atribuídos ao nome dele como registro histórico");
  expect(dialog.textContent).toContain("a conta e as credenciais serão apagadas");
  expect(dialog.textContent).toContain("é irreversível");

  fireEvent.click(within(dialog).getByRole("button", { name: "Excluir definitivamente" }));
  await waitFor(() => expect(mocks.del).toHaveBeenCalledWith("/admin/users/2/definitive"));
  expect(await screen.findByText("Usuário excluído definitivamente.")).toBeInTheDocument();
});

it("inactivo con historia: la tarjeta no pinta ningún «0» suelto bajo el botón definitivo", async () => {
  const { container } = render(<AdminDashboard />);
  await screen.findByTestId("admin-worker-delete-definitive-2");
  // El motivo de bloqueo es solo del activo con historia: en esta tarjeta no existe.
  expect(screen.queryByTestId("admin-worker-delete-disabled-reason-2")).toBeNull();
  // Regresión del 30/12/2026: la condición del motivo encadenaba `w.is_active`
  // (número 0/1) con `&&`, y para el inactivo la expresión valía 0, que React
  // pintaba como texto suelto bajo «Excluir definitivamente». Ninguna celda
  // puede llevar un nodo de texto que sea solo ese cero.
  const strayZeros = Array.from(container.querySelectorAll("td"))
    .flatMap((td) => Array.from(td.childNodes))
    .filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim() === "0");
  expect(strayZeros).toHaveLength(0);
});

it("activo con historia: sigue como el PR2, sin botón definitivo", async () => {
  render(<AdminDashboard />);
  const button = await screen.findByTestId("admin-worker-delete-4");
  expect(button).toBeDisabled();
  expect(screen.getByTestId("admin-worker-delete-disabled-reason-4").textContent).toContain("desative primeiro");
  expect(screen.queryByTestId("admin-worker-delete-definitive-4")).toBeNull();
  fireEvent.click(button);
  expect(mocks.del).not.toHaveBeenCalled();
});

it("inactivo sin historia: exclusión normal, sin botón definitivo", async () => {
  render(<AdminDashboard />);
  const button = await screen.findByTestId("admin-worker-delete-3");
  expect(button).toBeEnabled();
  expect(screen.queryByTestId("admin-worker-delete-definitive-3")).toBeNull();
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole("button", { name: "Excluir permanentemente" }));
  await waitFor(() => expect(mocks.del).toHaveBeenCalledWith("/admin/users/3"));
});

it("un 400 USER_MUST_BE_DEACTIVATED se muestra con el mensaje del servidor", async () => {
  mocks.del.mockRejectedValue(
    new mocks.ApiClientError(400, "Não é possível excluir definitivamente um usuário ativo. Desative o usuário antes da exclusão definitiva.", undefined, "USER_MUST_BE_DEACTIVATED", {
      error: "Não é possível excluir definitivamente um usuário ativo. Desative o usuário antes da exclusão definitiva.",
      code: "USER_MUST_BE_DEACTIVATED",
    }),
  );
  render(<AdminDashboard />);
  fireEvent.click(await screen.findByTestId("admin-worker-delete-definitive-2"));
  const dialogEl = await screen.findByTestId("admin-worker-delete-definitive-dialog");
  fireEvent.click(within(dialogEl).getByRole("button", { name: "Excluir definitivamente" }));
  await waitFor(() => expect(mocks.del).toHaveBeenCalledWith("/admin/users/2/definitive"));
  expect(
    await screen.findByText(/Não é possível excluir definitivamente um usuário ativo/),
  ).toBeInTheDocument();
});
