-- "Combinés spéciaux": tickets built from the day's published special selections only.
alter table public.tickets drop constraint tickets_kind_check;
alter table public.tickets add constraint tickets_kind_check check (kind in ('day', 'week', 'special'));
