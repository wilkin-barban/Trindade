import { forwardRef, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { cn } from '../../lib/utils';

export type InlineMessageTone = 'error' | 'success' | 'warn' | 'info';

const TONES: Record<InlineMessageTone, { box: string; Icon: typeof Info }> = {
  error: { box: 'border-red-200 bg-red-50 text-red-800', Icon: XCircle },
  success: { box: 'border-green-200 bg-green-50 text-green-800', Icon: CheckCircle2 },
  warn: { box: 'border-amber-200 bg-amber-50 text-amber-800', Icon: AlertTriangle },
  info: { box: 'border-blue-200 bg-blue-50 text-blue-800', Icon: Info },
};

/**
 * Fase D3: el único mensaje inline de la web.
 *
 * Antes convivían banner suelto, texto rojo `text-xs` sin fondo y avisos con
 * radio/color propios por módulo. Todo aviso que vive dentro de la página pasa
 * por aquí: mismo radio de tarjeta, fondo tonal, icono (el color no es la única
 * señal), texto de 14px y rol según el tono. El resultado de una acción sigue
 * siendo `MessageDialog` y la confirmación destructiva `ConfirmDialog`: tres
 * piezas, un solo sistema, sin `window.*`.
 */
export const InlineMessage = forwardRef<
  HTMLDivElement,
  {
    tone?: InlineMessageTone;
    children: ReactNode;
    className?: string;
    testId?: string;
    /** `note` para avisos persistentes de módulo (p. ej. Estoque no operativo). */
    role?: 'alert' | 'status' | 'note';
    id?: string;
  }
>(function InlineMessage({ tone = 'info', children, className, testId, role, id }, ref) {
  const { box, Icon } = TONES[tone];
  return (
    <div
      ref={ref}
      id={id}
      role={role ?? (tone === 'error' ? 'alert' : 'status')}
      data-testid={testId}
      className={cn('flex items-start gap-2 rounded-xl border px-3 py-2 text-sm leading-relaxed', box, className)}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
});
