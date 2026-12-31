import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n/config';
import { massasUnifiedRows } from '../../lib/massas-unified';
import type { AeroErpMovementItem } from '../../lib/aero-integration';
import type { MassaIndividualLaunch, MassaProductTotal } from '../../lib/massas';
import { MassasCollectiveTable } from './MassasCollectiveTable';
import { MassasUnifiedTable } from './MassasUnifiedTable';
import { MassasLaunchGrid } from './MassasLaunchGrid';

/**
 * The two lower sections of the massas screen, as the operator reads them.
 *
 * The ERP's seats used to live only in the unified card: the individual and collective sections read the local
 * table, so a worker who only typed on the company tablet had no boxes and no name in either of them. Now both
 * sections read the unified day, which also means the partial seat the plant cannot import has to stay visible
 * and untouchable.
 */

const DATE = '2026-11-04';

const CATALOG: MassaProductTotal[] = [
  { code: '1192', name: 'MASSA QUADRADA', unitsPerBox: 15, totalBoxes: 0, totalUnits: 0, openBoxUnits: 0 },
  { code: '1045', name: 'MASSA CASEIRA', unitsPerBox: 10, totalBoxes: 0, totalUnits: 0, openBoxUnits: 0 },
];

const ALICE_LAUNCH: MassaIndividualLaunch = {
  id: 111,
  launch_date: DATE,
  product_code: '1045',
  product_name: 'MASSA CASEIRA',
  boxes: 4,
  units: 40,
  user_id: 3,
  username: 'alice',
  display_name: 'Alice',
  ent_lan: null,
  created_at: `${DATE} 08:30:00`,
  updated_at: `${DATE} 08:30:00`,
};

function seat(
  args: Pick<AeroErpMovementItem, 'entLan' | 'productCode' | 'quantity' | 'operatorName'> &
    Partial<Pick<AeroErpMovementItem, 'ownerUserId' | 'ownerStatus'>>,
): AeroErpMovementItem {
  return {
    productDesc: 'MASSA',
    entryDate: DATE,
    movementType: 'E',
    ownerUserId: null,
    ...args,
  };
}

function renderTable(options: { seats?: AeroErpMovementItem[]; launches?: MassaIndividualLaunch[]; readOnly?: boolean; isAdmin?: boolean } = {}) {
  const launches = options.launches ?? [ALICE_LAUNCH];
  const movements =
    options.seats ??
    [
      // The seat of the day: 182 units of a 15-unit box, typed on the company tablet by a worker with no
      // Trindade account. It does not close whole boxes, so it is neither editable nor importable here.
      seat({ entLan: 35983, productCode: '001192', quantity: 182, operatorName: 'VINICIUS R' }),
      seat({ entLan: 35984, productCode: '1045', quantity: 30, operatorName: 'ALICE' }),
    ];
  const unifiedRows = massasUnifiedRows({ launches, movements, products: CATALOG });

  const onImport = vi.fn();
  const onStartEdit = vi.fn();
  const onDelete = vi.fn();

  const view = render(
    <MassasCollectiveTable
      products={CATALOG}
      launches={launches}
      currentUserId={1}
      isAdmin={options.isAdmin ?? true}
      readOnly={options.readOnly}
      unifiedRows={unifiedRows}
      unifiedDate={DATE}
      onImport={onImport}
      onStartEdit={onStartEdit}
      onDelete={onDelete}
    />,
  );

  return { ...view, unifiedRows, onImport, onStartEdit, onDelete };
}

describe('MassasLaunchGrid — one row per product', () => {
  /**
   * The launch grid of a phone: name on the left with the units-per-box as a subline, the field and the computed
   * units on the right. The name above the field was a stack, and ten products stacked are twenty lines to scroll
   * with a thumb before the operator reaches `Lançar`.
   */
  function renderGrid(options: { readOnly?: boolean; products?: MassaProductTotal[]; quantities?: Record<string, string> } = {}) {
    render(
      <MassasLaunchGrid
        products={options.products ?? CATALOG}
        quantities={options.quantities ?? { '1045': '4' }}
        onQuantityChange={vi.fn()}
        onLaunch={vi.fn()}
        submitting={false}
        readOnly={options.readOnly}
      />,
    );
    return screen.getByTestId('massas-product-1045');
  }

  it('keeps the name, its subline and the field in one row', () => {
    const row = renderGrid();

    expect(row.className).toContain('flex');
    expect(row.className).toContain('items-center');
    expect(row.className).not.toContain('flex-col');

    const name = within(row).getByText('MASSA CASEIRA');
    // The units per box are a 10px subline of the name, not a second column competing with the field.
    const perBox = within(row).getByText('10 un/cx');
    expect(perBox.className).toContain('text-xs');
    expect(name.parentElement).toBe(perBox.parentElement);

    const field = within(row).getByRole('spinbutton');
    // The field is the name's sibling column, never its child: no stacking.
    expect(name.parentElement?.contains(field)).toBe(false);
    expect(field.parentElement?.parentElement).toBe(row);
    expect(within(row).getByText('40 un')).toBeInTheDocument();
  });

  it('lays the products out one, two and three per row instead of five', () => {
    renderGrid();

    const grid = screen.getByTestId('massas-product-1045').parentElement!;
    expect(grid.className).toContain('grid-cols-1');
    expect(grid.className).toContain('sm:grid-cols-2');
    expect(grid.className).toContain('xl:grid-cols-3');
  });

  it('puts the closed day\'s total where the field would be', () => {
    const row = renderGrid({ readOnly: true });

    expect(within(row).getByTestId('massas-closed-1045').textContent).toBe('0 cx');
    expect(within(row).queryByRole('spinbutton')).toBeNull();
    // Still one row, still the subline under the name.
    expect(within(row).getByText('10 un/cx').className).toContain('text-xs');
    expect(within(row).queryByTestId('massas-already-1045')).toBeNull();
  });

  it('separates what was already launched today from this shipment and the day total', () => {
    renderGrid({
      products: CATALOG.map((product) =>
        product.code === '1045' ? { ...product, totalBoxes: 10, totalUnits: 88 } : product,
      ),
      quantities: { '1045': '2' },
    });

    const row = screen.getByTestId('massas-product-1045');
    expect(within(row).getByTestId('massas-already-1045').textContent).toContain('10 cx / 88 un');
    expect(within(row).getByTestId('massas-day-total-1045').textContent).toContain('12 cx / 108 un');
    expect(within(row).getByTestId('massas-already-1045').textContent).toContain(i18n.t('massas.alreadyLaunchedToday'));
    expect(screen.getByTestId('massas-summary-already').textContent).toContain('10 cx / 88 un');
    expect(screen.getByTestId('massas-summary-shipment').textContent).toContain('2 cx / 20 un');
    expect(screen.getByTestId('massas-summary-day-total').textContent).toContain('12 cx / 108 un');
  });

  it('shows zero already launched and zero day total on an empty day', () => {
    renderGrid({ quantities: {} });

    const row = screen.getByTestId('massas-product-1045');
    expect(within(row).getByTestId('massas-already-1045').textContent).toContain('0 cx / 0 un');
    expect(within(row).getByTestId('massas-day-total-1045').textContent).toContain('0 cx / 0 un');
    expect(screen.getByTestId('massas-summary-already').textContent).toContain('0 cx / 0 un');
    expect(screen.getByTestId('massas-summary-day-total').textContent).toContain('0 cx / 0 un');
  });
});

describe('MassasCollectiveTable — the unified day in both sections', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('es');
  });

  it('shows launch details and edit and delete in the production row without expansion', () => {
    const { onDelete } = renderTable({ seats: [] });
    expect(screen.queryByTestId('massas-individual-launches')).not.toBeInTheDocument();
    const row = screen.getByTestId('massas-unified-row-launch-111');
    expect(within(row).queryByRole('button', { name: /lanzamiento/i })).not.toBeInTheDocument();
    expect(within(row).getByText(new Date(ALICE_LAUNCH.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))).toBeInTheDocument();
    expect(within(row).getByText(/4 cx/)).toBeInTheDocument();
    expect(within(row).getByText(/40 un/)).toBeInTheDocument();
    expect(within(row).getByTitle(/Editar/i)).toBeInTheDocument();
    fireEvent.click(within(row).getByTitle(/Eliminar|Borrar|Excluir/i));
    expect(onDelete).toHaveBeenCalledWith(111);
  });

  it('hides launch mutations on a read-only day', () => {
    renderTable({ seats: [], readOnly: true });
    const row = screen.getByTestId('massas-unified-row-launch-111');
    expect(within(row).queryByTitle(/Editar/i)).not.toBeInTheDocument();
    expect(within(row).queryByTitle(/Eliminar|Borrar|Excluir/i)).not.toBeInTheDocument();
  });

  it('prevents a different non-admin from editing or deleting', () => {
    renderTable({ seats: [], isAdmin: false });
    const row = screen.getByTestId('massas-unified-row-launch-111');
    expect(within(row).queryByTitle(/Editar/i)).not.toBeInTheDocument();
    expect(within(row).queryByTitle(/Eliminar|Borrar|Excluir/i)).not.toBeInTheDocument();
  });

  it('shows each available launch and its own actions when a row contains several ids', () => {
    const second = { ...ALICE_LAUNCH, id: 112, boxes: 2, units: 15 };
    const [row] = massasUnifiedRows({ launches: [ALICE_LAUNCH], movements: [], products: CATALOG });
    const onDelete = vi.fn();
    render(<MassasUnifiedTable rows={[{ ...row, launchIds: [111, 112, 999] }]} date={DATE}
      launches={[ALICE_LAUNCH, second]} isAdmin onDelete={onDelete} />);
    const firstDetail = screen.getByTestId('massas-launch-detail-111');
    const secondDetail = screen.getByTestId('massas-launch-detail-112');
    expect(within(firstDetail).getByText(/4 cx · 40 un/)).toBeInTheDocument();
    expect(within(secondDetail).getByText(/2 cx · 15 un/)).toBeInTheDocument();
    expect(within(secondDetail).getByText(/incluye 1 caja abierta/)).toBeInTheDocument();
    fireEvent.click(within(secondDetail).getByTitle(/Eliminar|Borrar|Excluir/i));
    expect(onDelete).toHaveBeenCalledWith(112);
    expect(screen.queryByTestId('massas-launch-detail-999')).not.toBeInTheDocument();
  });

  it('indexes launches once and retains the first duplicate and row order', () => {
    const duplicate = { ...ALICE_LAUNCH, boxes: 99 };
    const second = { ...ALICE_LAUNCH, id: 112, boxes: 2, units: 20 };
    const launches = [ALICE_LAUNCH, duplicate, second];
    const find = vi.spyOn(launches, 'find');
    const [row] = massasUnifiedRows({ launches: [ALICE_LAUNCH], movements: [], products: CATALOG });
    render(<MassasUnifiedTable rows={[{ ...row, launchIds: [112, 999, 111] }]} date={DATE} launches={launches} isAdmin />);
    expect(find).not.toHaveBeenCalled();
    const details = screen.getAllByTestId(/^massas-launch-detail-/);
    expect(details.map((detail) => detail.dataset.testid)).toEqual(['massas-launch-detail-112', 'massas-launch-detail-111']);
    expect(within(details[1]).getByText(/4 cx · 40 un/)).toBeInTheDocument();
  });

  it('keeps the worker filter in the day production section, where it filters both tables', () => {
    renderTable();

    // The filter governs the day and the individual launches alike, so the control lives in the day section.
    // Reading it inside the individual list made it look like it only filtered that list.
    const unified = screen.getByTestId('massas-unified-card');
    const chips = within(unified).getByTestId('massas-worker-chips');
    expect(unified.contains(chips)).toBe(true);

    // The day subtotal travels with the filter: it is the selected worker's whole day.
    fireEvent.click(screen.getByTestId('filter-operator-vinicius r'));
    expect(within(unified).getByTestId('massas-worker-subtotal')).toBeInTheDocument();
    expect(within(unified).queryByTestId('massas-launch-detail-111')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('filter-operator-alice'));
    expect(within(unified).getByTestId('massas-launch-detail-111')).toBeInTheDocument();
    expect(within(unified).queryByTestId('massas-unified-row-seat-35983')).not.toBeInTheDocument();
  });

  it('combines product and worker filters in the rows and summary', () => {
    renderTable({ seats: [
      seat({ entLan: 35983, productCode: '1192', quantity: 30, operatorName: 'VINICIUS R' }),
      seat({ entLan: 35984, productCode: '1045', quantity: 30, operatorName: 'VINICIUS R' }),
    ] });
    const select = screen.getByLabelText('Producto');
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Todos los productos', 'MASSA CASEIRA', 'MASSA QUADRADA',
    ]);
    const summary = screen.getByTestId('massas-collective-summary');
    fireEvent.change(select, { target: { value: '1045' } });
    expect(screen.getByTestId('massas-unified-row-launch-111')).toBeInTheDocument();
    expect(screen.getByTestId('massas-unified-row-seat-35984')).toBeInTheDocument();
    expect(screen.queryByTestId('massas-unified-row-seat-35983')).not.toBeInTheDocument();
    expect(within(summary).getAllByText('70 un').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('filter-operator-alice'));
    expect(screen.queryByTestId('massas-unified-row-seat-35984')).not.toBeInTheDocument();
    expect(within(summary).getAllByText('40 un').length).toBeGreaterThan(0);
    fireEvent.change(select, { target: { value: 'all' } });
    expect(within(summary).getAllByText('40 un').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('filter-operator-all'));
    expect(screen.getByTestId('massas-unified-row-seat-35983')).toBeInTheDocument();
    expect(within(summary).getAllByText('70 un').length).toBeGreaterThan(0);
    expect(within(summary).getAllByText('30 un').length).toBeGreaterThan(0);
  });

  it('offers the ERP-only worker in the filter, with the boxes the day really occupies', () => {
    renderTable();

    const chips = screen.getByTestId('massas-worker-chips');
    expect(within(chips).getByText(/VINICIUS R/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('filter-operator-vinicius r'));

    // 182 units of a 15-unit box are 13 boxes, one of them open with two units.
    const individual = screen.getByTestId('massas-unified-card');
    expect(within(individual).getAllByText(/13 cx/).length).toBeGreaterThan(0);
    expect(within(individual).getAllByText(/182 un/).length).toBeGreaterThan(0);
    expect(within(individual).getAllByText(/incluye 1 caja abierta/).length).toBeGreaterThan(0);

    const collective = screen.getByTestId('massas-collective-summary');
    expect(within(collective).getAllByText('MASSA QUADRADA').length).toBeGreaterThan(0);
    expect(within(collective).getAllByText('13 cx').length).toBeGreaterThan(0);
    expect(within(collective).getAllByText('182 un').length).toBeGreaterThan(0);
    expect(within(collective).getAllByText(/incluye 1 caja abierta/).length).toBeGreaterThan(0);

    const subtotal = screen.getByTestId('massas-worker-subtotal');
    expect(within(subtotal).getByText(/13 cx/)).toBeInTheDocument();
    expect(within(subtotal).getByText(/182 un/)).toBeInTheDocument();
  });

  it('never offers to import the partial seat, but keeps it readable', () => {
    renderTable();

    expect(screen.queryByTestId('massas-import-35983')).not.toBeInTheDocument();
    const erpRow = screen.getByTestId('massas-unified-row-seat-35983');
    expect(within(erpRow).queryByTitle(/Editar/i)).not.toBeInTheDocument();
    expect(within(erpRow).queryByTitle(/Eliminar|Borrar|Excluir/i)).not.toBeInTheDocument();
    expect(screen.getAllByText(/No cierra cajas enteras|Não fecha caixas inteiras/).length).toBeGreaterThan(0);
  });

  it('still offers to import a seat that closes whole boxes', () => {
    // 30 units of a ten-unit box are three whole boxes; Alice owns the account the mirror resolved.
    renderTable({
      launches: [],
      seats: [
        seat({ entLan: 35990, productCode: '1045', quantity: 30, operatorName: 'ALICE', ownerUserId: 1 }),
      ],
    });

    expect(screen.getByTestId('massas-import-35990')).toBeInTheDocument();
  });

  it('keeps a local launch editable and readable in its production row', () => {
    const { onStartEdit } = renderTable({ seats: [] });

    const editButton = screen.getAllByTitle(/Editar|Editar lançamento/i)[0];
    expect(editButton).toBeInTheDocument();
    fireEvent.click(editButton);
    expect(onStartEdit).toHaveBeenCalledWith(ALICE_LAUNCH);
  });

  it('never offers to edit or delete a launch the ERP already has', () => {
    const seats = [seat({ entLan: 40002, productCode: '1045', quantity: 40, operatorName: 'ALICE' })];
    // Delphi holds the seat. A common account sees the lock and no controls.
    const { unmount } = renderTable({ launches: [ALICE_LAUNCH], seats, isAdmin: false });
    expect(screen.getByTestId('massas-settled-111')).toBeInTheDocument();
    expect(screen.queryByTitle(/^(Editar|Editar lançamento)$/i)).not.toBeInTheDocument();
    expect(screen.queryByTitle(/^(Eliminar|Borrar|Excluir)$/i)).not.toBeInTheDocument();
    unmount();
    // Regla de Wilkin (21/12/2026): conciliado no se desbloquea, ni siendo
    // Administrador. Queda solo «Bloqueado pelo ERP», sin botones.
    renderTable({ launches: [ALICE_LAUNCH], seats, isAdmin: true });
    expect(screen.getByTestId('massas-settled-111')).toBeInTheDocument();
    expect(screen.queryByTitle(/^(Editar|Editar lançamento)$/i)).not.toBeInTheDocument();
    expect(screen.queryByTitle(/^(Eliminar|Borrar|Excluir)$/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('massas-override-edit-111')).not.toBeInTheDocument();
    expect(screen.queryByTestId('massas-override-delete-111')).not.toBeInTheDocument();
  });

  it('does not double count a launch the ERP already has', () => {
    renderTable({
      launches: [ALICE_LAUNCH],
      seats: [seat({ entLan: 40001, productCode: '1045', quantity: 40, operatorName: 'ALICE' })],
    });

    const collective = screen.getByTestId('massas-collective-summary');
    // One reconciled row: four boxes, never eight.
    expect(within(collective).getAllByText('4 cx').length).toBeGreaterThan(0);
    expect(within(collective).queryAllByText('8 cx')).toHaveLength(0);
  });
});
