import { forwardRef, useState, type InputHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff } from 'lucide-react';
import { Input } from './input';
import { cn } from '../../lib/utils';

export interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /** Test id del botón ojo; por defecto, el del campo más `-toggle`. */
  toggleTestId?: string;
  'data-testid'?: string;
}

/**
 * Campo de contraseña con mostrar/ocultar, el mismo en login, cambio, registro,
 * perfil y credenciales ERP (Fase D4). Nace enmascarado siempre: enseñarla es
 * una decisión de quien tipea, con un objetivo táctil de 44px y nombre accesible
 * en el idioma activo. El valor no cambia al alternar; solo cambia `type`.
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  ({ className, toggleTestId, disabled, 'data-testid': dataTestId, ...props }, ref) => {
    const { t } = useTranslation();
    const [visible, setVisible] = useState(false);
    const fieldTestId = dataTestId;
    return (
      <div className="relative">
        <Input
          ref={ref}
          {...props}
          data-testid={dataTestId}
          type={visible ? 'text' : 'password'}
          disabled={disabled}
          className={cn('pr-12', className)}
        />
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          disabled={disabled}
          aria-label={visible ? t('ui.hidePassword') : t('ui.showPassword')}
          aria-pressed={visible}
          title={visible ? t('ui.hidePassword') : t('ui.showPassword')}
          data-testid={toggleTestId ?? (fieldTestId ? `${fieldTestId}-toggle` : undefined)}
          className="absolute right-0 top-0 inline-flex h-full min-h-[44px] w-11 items-center justify-center rounded-r-lg text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {visible ? <EyeOff className="h-5 w-5" aria-hidden="true" /> : <Eye className="h-5 w-5" aria-hidden="true" />}
        </button>
      </div>
    );
  },
);
PasswordInput.displayName = 'PasswordInput';
