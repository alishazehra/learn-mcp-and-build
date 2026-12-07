CREATE UNIQUE INDEX business_events_threshold_month_unique
  ON public.business_events (org_id, (payload->>'month'))
  WHERE name = 'sales.threshold_reached';
