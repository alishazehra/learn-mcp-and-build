import React, { type ReactNode } from "react";
import type { WidgetView } from "./contract";

type WidgetFrameProps = {
  view: WidgetView;
  notice?: string;
  error?: string | null;
  message?: string;
  empty?: boolean;
  children?: ReactNode;
};

/**
 * Every widget renders inside this frame so titles, period labels, errors and
 * the untrusted-data note look and behave the same everywhere.
 */
export function WidgetFrame({ view, notice, error, message, empty, children }: WidgetFrameProps) {
  return <main className={`widget widget-${view.kind}`}>
    <header className="widget-header">
      <div>
        <h1>{view.title}</h1>
        {view.subtitle && <p className="widget-subtitle">{view.subtitle}</p>}
      </div>
      {view.period?.label && <span className="widget-period">{view.period.label}</span>}
    </header>
    {error
      ? <p className="widget-error" role="alert">{error}</p>
      : empty
        ? <p className="widget-empty" role="status">{message ?? "No data to show."}</p>
        : children}
    {notice && <p className="widget-notice">{notice}</p>}
  </main>;
}
