"use client";

import { useFormStatus } from "react-dom";
import type { CSSProperties, ReactNode } from "react";

/** Submit button for the mutation forms: disables itself and dims while the form action is pending
 *  (and whenever the caller says it may not be submitted yet). */
export function SubmitButton({
  className,
  style,
  disabled = false,
  children,
}: {
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={className}
      style={pending ? { ...style, opacity: 0.6, cursor: "default" } : disabled ? { ...style, opacity: 0.45, cursor: "not-allowed" } : style}
      disabled={pending || disabled}
    >
      {children}
    </button>
  );
}
