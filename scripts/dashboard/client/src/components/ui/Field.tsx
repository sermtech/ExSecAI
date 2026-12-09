import { createContext, useContext, useId } from 'react';
import type {
  InputHTMLAttributes,
  ReactNode,
  Ref,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';

/**
 * Form-field primitives (DESIGN-SYSTEM.md sections 4, 8, 9, 13).
 *
 * `Field` owns the label, help and error text and hands the control inside it
 * its id, aria-describedby, aria-invalid and required through context.
 * `Input`, `Select` and `Textarea` also work standalone.
 */

interface FieldContextValue {
  id: string;
  describedBy?: string;
  invalid: boolean;
  required: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

export function Field({
  label,
  help,
  error,
  required,
  children,
  className,
}: {
  label: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  const hasHelp = help != null && help !== false && help !== '';
  const hasError = error != null && error !== false && error !== '';
  const describedBy = [hasHelp && `${id}-help`, hasError && `${id}-error`].filter(Boolean).join(' ') || undefined;

  return (
    <FieldContext.Provider value={{ id, describedBy, invalid: hasError, required: !!required }}>
      <div className={className}>
        <label htmlFor={id} className="block text-body font-medium text-fg-2 mb-1">
          {label}
          {required && <span aria-hidden="true"> *</span>}
        </label>
        {children}
        {hasHelp && <p id={`${id}-help`} className="text-cap text-fg-muted mt-1">{help}</p>}
        {hasError && <p id={`${id}-error`} className="text-cap text-err mt-1">{error}</p>}
      </div>
    </FieldContext.Provider>
  );
}

const BASE =
  'w-full rounded-md border bg-[var(--bg-input)] text-fg placeholder:text-fg-muted px-2.5 ' +
  'focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--border-focus)] ' +
  'disabled:opacity-50 disabled:cursor-not-allowed coarse:text-lead';
const SINGLE_LINE = 'h-8 text-body coarse:min-h-11';
const MULTI_LINE = 'py-1.5 text-body';

function controlProps(
  explicit: { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling'; required?: boolean },
  invalidProp: boolean | undefined,
  ctx: FieldContextValue | null,
) {
  const invalid = !!invalidProp || !!ctx?.invalid;
  return {
    invalid,
    attrs: {
      id: explicit.id ?? ctx?.id,
      'aria-describedby': explicit['aria-describedby'] ?? ctx?.describedBy,
      'aria-invalid': explicit['aria-invalid'] ?? (invalid ? true : undefined),
      required: explicit.required ?? (ctx?.required ? true : undefined),
    },
  };
}

function classes(shape: string, invalid: boolean, className?: string) {
  return [BASE, shape, invalid ? 'border-err' : 'border-line-strong', className].filter(Boolean).join(' ');
}

export function Input({
  invalid,
  className,
  ref,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean; ref?: Ref<HTMLInputElement> }) {
  const c = controlProps(props, invalid, useContext(FieldContext));
  return <input {...props} {...c.attrs} ref={ref} className={classes(SINGLE_LINE, c.invalid, className)} />;
}

export function Select({
  invalid,
  className,
  ref,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean; ref?: Ref<HTMLSelectElement> }) {
  const c = controlProps(props, invalid, useContext(FieldContext));
  return (
    <select
      {...props}
      {...c.attrs}
      ref={ref}
      className={classes(`${SINGLE_LINE} appearance-auto`, c.invalid, className)}
    />
  );
}

export function Textarea({
  invalid,
  className,
  ref,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean; ref?: Ref<HTMLTextAreaElement> }) {
  const c = controlProps(props, invalid, useContext(FieldContext));
  return <textarea {...props} {...c.attrs} ref={ref} className={classes(MULTI_LINE, c.invalid, className)} />;
}
