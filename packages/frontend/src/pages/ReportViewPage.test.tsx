import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

/**
 * A saved report opens as the message it becomes.
 *
 * The operator fills the report, presses save, and what they get is the text the group will read with the four
 * decisions under it: send, print, fix, close. The reading view is still there for whoever opens the report from
 * the history -- one route, two entry points, and no second screen to keep in sync.
 */
const get = vi.fn();

vi.mock('../api/client', () => ({
  api: {
    get: (...args: unknown[]) => get(...args),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    upload: vi.fn(),
  },
  ApiClientError: class ApiClientError extends Error {},
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'es' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, username: 'wilkin', role: 'Administrador' } }),
}));

const { ReportViewPage } = await import('./ReportViewPage');

const REPORT = {
  id: 5,
  turno: 'tarde',
  report_date: '2026-11-16',
  notes: null,
  created_at: '2026-11-16T12:00:00.000Z',
  updated_at: '2026-11-16T12:00:00.000Z',
  user: { id: 1, display_name: 'Wilkin' },
  items: [],
  temperatures: [],
  photos: [],
};

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/reports/:id" element={<ReportViewPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  get.mockReset();
  get.mockImplementation(async (url: string) => {
    if (url === '/reports/5') return { report: REPORT };
    if (url === '/reports/5/photos') return { photos: [] };
    if (url.startsWith('/reports/5/export')) return { text: '🌅 *RELATÓRIO — TURNO DA TARDE*\n\n📅 *Data:* 16/11/2026' };
    // The reading view asks for the catalogue to draw its groups, and every section it embeds asks for its own
    // day; one empty answer shape keeps all of them quiet.
    if (url.startsWith('/reports/categories')) return { categories: [] };
    return {
      date: '2026-11-16',
      operators: [],
      products: [],
      launches: [],
      rows: [],
      receipts: [],
      lines: [],
      movements: [],
      totalBoxes: 0,
      totalUnits: 0,
      movementCount: 0,
    };
  });
});

describe('ReportViewPage after a save', () => {
  it('shares the photo as a file with the full export including its link', async () => {
    const text = 'Relatório\n📸 *FOTOS:*\nhttps://example.test/photo.jpg';
    const baseGet = get.getMockImplementation()!;
    get.mockImplementation(async (url: string) => {
      if (url === '/reports/5/photos') return { photos: [{ id: 1, url: '/photo.jpg' }] };
      if (url === '/reports/5/export') return { text };
      return baseGet(url);
    });
    const originalShare = navigator.share;
    const originalCanShare = navigator.canShare;
    const share = vi.fn(async (_data: ShareData) => undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, blob: async () => new Blob(['photo'], { type: 'image/jpeg' }) } as Response);
    try {
      renderAt('/reports/5?saved=1');
      await waitFor(() => expect(screen.getByTestId('report-share-text').textContent).toContain('FOTOS'));
      fireEvent.click(screen.getByTestId('report-share-whatsapp'));
      await waitFor(() => expect(share).toHaveBeenCalled());
      expect(share.mock.calls[0]?.[0].text).toBe(text);
      expect(share.mock.calls[0]?.[0].files).toHaveLength(1);
      expect(get).not.toHaveBeenCalledWith('/reports/5/export?captions=1');
    } finally {
      fetchSpy.mockRestore();
      Object.defineProperty(navigator, 'share', { value: originalShare, configurable: true });
      Object.defineProperty(navigator, 'canShare', { value: originalCanShare, configurable: true });
    }
  });
  it('stays in the app and explains it when the photos cannot be downloaded', async () => {
    get.mockImplementation(async (url: string) => {
      if (url === '/reports/5') return { report: REPORT };
      if (url === '/reports/5/photos') return { photos: [{ id: 1, url: '/missing.jpg' }] };
      if (url === '/reports/5/export') return { text: 'Relatório\n📸 *FOTOS:*\nhttps://example.test/photo.jpg' };
      if (url === '/reports/5/export?captions=1') return { text: 'Relatório sem links' };
      return { categories: [], operators: [], products: [], launches: [], rows: [], receipts: [], lines: [] };
    });
    const share = vi.fn(async () => undefined);
    const originalShare = navigator.share;
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    try {
      renderAt('/reports/5?saved=1');
      await waitFor(() => expect(screen.getByTestId('report-share-text').textContent).toContain('FOTOS'));
      fireEvent.click(screen.getByTestId('report-share-whatsapp'));

      // La evidencia no llegó: no se abre ninguna hoja con el texto solo, y la pantalla lo dice.
      await waitFor(() => expect(screen.getByText('share.photosFailed')).toBeTruthy());
      expect(share).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      Object.defineProperty(navigator, 'share', { value: originalShare, configurable: true });
    }
  });
  it('never falls back silently when the device cannot attach the photos: warns and offers copying the summary', async () => {
    get.mockImplementation(async (url: string) => {
      if (url === '/reports/5') return { report: REPORT };
      if (url === '/reports/5/photos') return { photos: [{ id: 1, url: '/photo.jpg' }] };
      if (url === '/reports/5/export') return { text: 'Relatório\n📸 *FOTOS:*\nhttps://example.test/photo.jpg' };
      return { categories: [], operators: [], products: [], launches: [], rows: [], receipts: [], lines: [] };
    });
    const originalShare = navigator.share;
    const originalCanShare = navigator.canShare;
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const share = vi.fn(async () => undefined);
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: () => false, configurable: true });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, blob: async () => new Blob(['photo'], { type: 'image/jpeg' }) } as Response);
    try {
      renderAt('/reports/5?saved=1');
      await waitFor(() => expect(screen.getByTestId('report-share-text').textContent).toContain('FOTOS'));
      fireEvent.click(screen.getByTestId('report-share-whatsapp'));

      await waitFor(() => expect(screen.getByTestId('report-share-note').textContent).toBe('share.filesUnsupported'));
      expect(share).not.toHaveBeenCalled();
      expect(writeText).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId('report-share-copy'));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('FOTOS')));
      await waitFor(() => expect(screen.getByTestId('report-share-note').textContent).toBe('reports.shareCopied'));
    } finally {
      fetchSpy.mockRestore();
      Object.defineProperty(navigator, 'share', { value: originalShare, configurable: true });
      Object.defineProperty(navigator, 'canShare', { value: originalCanShare, configurable: true });
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
  it('opens the message card with the four decisions when the operator just saved it', async () => {
    renderAt('/reports/5?saved=1');

    await waitFor(() => expect(screen.getByTestId('report-share-card')).toBeTruthy());
    await waitFor(() =>
      expect(screen.getByTestId('report-share-text').textContent).toContain('RELATÓRIO — TURNO DA TARDE'),
    );

    expect(screen.getByTestId('report-share-whatsapp')).toBeTruthy();
    expect(screen.getByTestId('report-share-pdf')).toBeTruthy();
    expect(screen.getByTestId('report-share-edit')).toBeTruthy();
    expect(screen.getByTestId('report-share-close')).toBeTruthy();
    // Copying is not one of the four.
    expect(screen.queryByTestId('report-share-copy')).toBeNull();
    // The reading view is behind Editar, not underneath the card.
    expect(screen.queryByTestId('export-pdf-btn')).toBeNull();
  });

  /**
   * El botón de compartir nunca se queda sin hacer nada.
   *
   * El dueño reportó que el botón no funcionaba: sin hoja nativa y sin portapapeles disponible el ayudante
   * devolvía `failed` y no abría nada. Ahora abre WhatsApp con el texto en el enlace y lo dice en la nota.
   */
  it('opens WhatsApp with the text when neither the share sheet nor the clipboard is available', async () => {
    const originalShare = navigator.share;
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
    const open = vi.fn((url: string) => ({ url }));
    const originalOpen = window.open;
    Object.defineProperty(window, 'open', { value: open, configurable: true, writable: true });

    try {
      renderAt('/reports/5?saved=1');
      await waitFor(() => expect(screen.getByTestId('report-share-card')).toBeTruthy());

      fireEvent.click(screen.getByTestId('report-share-whatsapp'));

      await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
      expect(open.mock.calls[0]?.[0]).toContain('https://api.whatsapp.com/send?text=');
      await waitFor(() =>
        expect(screen.getByText('reports.shareWhatsAppOpened')).toBeTruthy(),
      );
    } finally {
      Object.defineProperty(navigator, 'share', { value: originalShare, configurable: true });
      Object.defineProperty(navigator, 'clipboard', { value: originalClipboard, configurable: true });
      Object.defineProperty(window, 'open', { value: originalOpen, configurable: true, writable: true });
    }
  });

  it('opens the share card, read-only, for whoever comes from the history on a past day', async () => {
    renderAt('/reports/5?share=1');

    // El histórico abre el reporte como el mensaje que es: la misma tarjeta, sin Editar y con Volver.
    await waitFor(() => expect(screen.getByTestId('report-share-card')).toBeTruthy());
    // El enlace de vuelta, y el texto sale de la traducción: acá se afirma la puerta, no la cadena.
    expect(screen.getByTestId('report-share-back')).toHaveAttribute('href', '/loading/reports-history');
    expect(screen.queryByTestId('report-share-edit')).toBeNull();
    expect(screen.getByTestId('report-share-close')).toBeTruthy();
    expect(screen.queryByTestId('export-pdf-btn')).toBeNull();
  });

  it('shows Editar on the share card from history when the report is today and canEdit is true', async () => {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const todayReport = { ...REPORT, id: 99, report_date: today, canEdit: true };
    get.mockImplementation(async (url: string) => {
      if (url === '/reports/99') return { report: todayReport };
      if (url === '/reports/99/photos') return { photos: [] };
      if (url === '/reports/99/export') return { text: '🌅 *RELATÓRIO — HOJE*' };
      if (url.startsWith('/reports/categories')) return { categories: [] };
      return { date: today, operators: [], products: [], launches: [], rows: [], receipts: [], lines: [] };
    });

    renderAt('/reports/99?share=1');

    await waitFor(() => expect(screen.getByTestId('report-share-card')).toBeTruthy());
    expect(screen.getByTestId('report-share-back')).toHaveAttribute('href', '/loading/reports-history');
    expect(screen.getByTestId('report-share-edit')).toBeTruthy();
  });

  it('hides Editar on the share card from history when the report is today but canEdit is false', async () => {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const todayReport = { ...REPORT, id: 98, report_date: today, canEdit: false };
    get.mockImplementation(async (url: string) => {
      if (url === '/reports/98') return { report: todayReport };
      if (url === '/reports/98/photos') return { photos: [] };
      if (url === '/reports/98/export') return { text: '🌅 *RELATÓRIO — HOJE*' };
      if (url.startsWith('/reports/categories')) return { categories: [] };
      return { date: today, operators: [], products: [], launches: [], rows: [], receipts: [], lines: [] };
    });

    renderAt('/reports/98?share=1');

    await waitFor(() => expect(screen.getByTestId('report-share-card')).toBeTruthy());
    expect(screen.getByTestId('report-share-back')).toHaveAttribute('href', '/loading/reports-history');
    expect(screen.queryByTestId('report-share-edit')).toBeNull();
  });

  it('keeps the reading view for whoever opens the report by its own URL', async () => {
    renderAt('/reports/5');

    await waitFor(() => expect(screen.getByTestId('export-pdf-btn')).toBeTruthy());
    expect(screen.queryByTestId('report-share-card')).toBeNull();
  });
});
