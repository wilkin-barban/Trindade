import type { Config } from 'tailwindcss';

/**
 * Fase D3 (diseño web): tokens únicos de contraste, radio y sombra.
 *
 * El contraste no se arregla pantalla por pantalla: los tonos que la auditoría
 * encontró por debajo de AA como texto (gray-400 2,54:1) o como fondo con texto
 * blanco (green-600 3,3:1, emerald-600, amber-600, red-500 como texto) apuntan
 * aquí al escalón siguiente de su misma familia, que sí pasa AA. Así ningún
 * `text-gray-400` ni botón verde nuevo puede volver a nacer ilegible.
 * Radios: tarjeta y diálogo 12px, control 8–12px (design/system.md); sombras:
 * una sola escala baja, sin variantes decorativas por módulo.
 */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        gray: { 400: '#6b7280' },
        green: { 600: '#15803d' },
        emerald: { 600: '#047857' },
        amber: { 600: '#b45309' },
        red: { 500: '#dc2626' },
      },
      fontSize: {
        // Piso tipográfico D3: nada por debajo de 12px en la web.
        xs: ['0.75rem', { lineHeight: '1rem' }],
      },
      borderRadius: {
        md: '0.5rem',
        lg: '0.75rem',
        xl: '0.75rem',
        '2xl': '1rem',
      },
      boxShadow: {
        xs: '0 1px 2px 0 rgb(17 24 39 / 0.06)',
        sm: '0 1px 2px 0 rgb(17 24 39 / 0.06)',
        DEFAULT: '0 1px 2px 0 rgb(17 24 39 / 0.06)',
        md: '0 2px 8px -2px rgb(17 24 39 / 0.12)',
        lg: '0 8px 24px -8px rgb(17 24 39 / 0.18)',
        xl: '0 16px 40px -12px rgb(17 24 39 / 0.25)',
        '2xl': '0 16px 40px -12px rgb(17 24 39 / 0.25)',
      },
    },
  },
  plugins: [],
} satisfies Config;
