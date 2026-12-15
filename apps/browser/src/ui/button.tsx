import type { ComponentProps } from "react";

// Shadcn icon button variants for compact extension toolbars.
export function IconButton({
  label,
  variant = "ghost",
  children,
  ...props
}: ComponentProps<"button"> & {
  label: string;
  variant?: "ghost" | "primary" | "destructive";
}) {
  const style = {
    ghost: "",
    primary: " assistant-primary",
    destructive: " mic-recording",
  }[variant];
  return (
    <button
      type="button"
      data-slot="button"
      className={"assistant-icon" + style}
      title={label}
      aria-label={label}
      {...props}
    >
      {children}
    </button>
  );
}
