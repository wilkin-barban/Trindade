import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import i18n from '../../i18n/config';
import { PasswordInput } from './password-input';

/** Fase D4: mostrar/ocultar contraseña, un solo componente para todos los campos. */
describe('PasswordInput', () => {
  it('nace enmascarado y el ojo alterna sin perder el valor', async () => {
    await i18n.changeLanguage('es');
    render(<PasswordInput data-testid="pw" defaultValue="secreto-largo" aria-label="Contraseña" />);
    const field = screen.getByTestId('pw');
    expect(field).toHaveAttribute('type', 'password');
    const toggle = screen.getByTestId('pw-toggle');
    expect(toggle).toHaveAccessibleName('Mostrar contraseña');
    expect(toggle.className).toContain('w-11');
    fireEvent.click(toggle);
    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveValue('secreto-largo');
    expect(toggle).toHaveAccessibleName('Ocultar contraseña');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toggle);
    expect(field).toHaveAttribute('type', 'password');
  });
});
