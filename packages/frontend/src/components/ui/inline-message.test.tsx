import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { InlineMessage } from './inline-message';

/** Fase D3: un solo mensaje inline — tono, rol, radio y tamaño únicos. */
describe('InlineMessage', () => {
  it('error anuncia como alert con fondo tonal y texto de 14px', () => {
    render(<InlineMessage tone="error" testId="msg">No se pudo guardar</InlineMessage>);
    const box = screen.getByTestId('msg');
    expect(box.getAttribute('role')).toBe('alert');
    expect(box.className).toContain('bg-red-50');
    expect(box.className).toContain('rounded-xl');
    expect(box.className).toContain('text-sm');
    expect(screen.getByText('No se pudo guardar')).toBeTruthy();
  });

  it('aviso persistente de módulo usa role note sin gritar', () => {
    render(
      <InlineMessage tone="warn" role="note" testId="msg">
        Módulo no operativo
      </InlineMessage>,
    );
    expect(screen.getByTestId('msg').getAttribute('role')).toBe('note');
    expect(screen.getByTestId('msg').className).toContain('bg-amber-50');
  });
});
