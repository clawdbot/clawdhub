import type { ReactNode } from "react";
import { DialogContent, DialogTitle } from "./ui/dialog";

/** Shared compact header and scrollable body for Template capability previews. */
export function TemplateCapabilityDialog({
  icon,
  title,
  subtitle,
  children,
}: {
  icon: ReactNode;
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
}) {
  return (
    <DialogContent
      className="template-capability-dialog"
      {...(!subtitle && { "aria-describedby": undefined })}
    >
      <header>
        {icon}
        <div>
          <DialogTitle>{title}</DialogTitle>
          {subtitle}
        </div>
      </header>
      <div className="template-capability-dialog-body">{children}</div>
    </DialogContent>
  );
}
