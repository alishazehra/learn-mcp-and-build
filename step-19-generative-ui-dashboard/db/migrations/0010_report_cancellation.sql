ALTER TABLE public.reports DROP CONSTRAINT reports_status_check;
--> statement-breakpoint
ALTER TABLE public.reports ADD CONSTRAINT reports_status_check
  CHECK (status IN ('queued', 'running', 'awaiting_confirmation', 'awaiting_approval', 'approval_sent', 'published', 'refused', 'failed', 'cancelled'));
