begin;

create table public.family_calendars (
    id uuid primary key default gen_random_uuid(),
    revision bigint not null default 0 check (revision >= 0),
    events jsonb not null default '[]'::jsonb check (jsonb_typeof(events) = 'array'),
    updated_at timestamptz not null default now()
);

create table public.family_calendar_members (
    family_id uuid not null references public.family_calendars(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    primary key (family_id, user_id)
);

create index family_calendar_members_by_user on public.family_calendar_members (user_id, family_id);

alter table public.family_calendars enable row level security;
alter table public.family_calendar_members enable row level security;

revoke all on public.family_calendars, public.family_calendar_members from public, anon, authenticated;
grant select on public.family_calendars, public.family_calendar_members to authenticated;

create policy "Members can read their own membership"
on public.family_calendar_members for select to authenticated
using (user_id = (select auth.uid()));

create policy "Members can read their family calendar"
on public.family_calendars for select to authenticated
using (
    exists (
        select 1
        from public.family_calendar_members as member
        where member.family_id = family_calendars.id
          and member.user_id = (select auth.uid())
    )
);

-- Only the project administrator can grant membership. Writes go through this
-- revision check so an older browser cannot overwrite a newer shared calendar.
create function public.save_family_calendar(
    p_family_id uuid,
    p_expected_revision bigint,
    p_events jsonb
)
returns public.family_calendars
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller_id uuid := auth.uid();
    saved public.family_calendars;
    event_count integer;
begin
    perform 1
    from public.family_calendar_members
    where family_id = p_family_id and user_id = caller_id
    for key share;

    if not found then
        raise exception using errcode = '42501', message = 'family_calendar_access_denied';
    end if;

    if p_expected_revision is null or p_expected_revision < 0
       or jsonb_typeof(p_events) is distinct from 'array'
       or octet_length(p_events::text) > 4000000 then
        raise exception using errcode = '22023', message = 'invalid_family_calendar_snapshot';
    end if;

    event_count := jsonb_array_length(p_events);
    if event_count > 5000 or exists (
        select 1
        from jsonb_array_elements(p_events) as item(event)
        where jsonb_typeof(event) is distinct from 'object'
           or jsonb_typeof(event->'id') is distinct from 'string'
           or char_length(btrim(event->>'id')) not between 1 and 150
           or jsonb_typeof(event->'title') is distinct from 'string'
           or char_length(event->>'title') > 100
           or jsonb_typeof(event->'date') is distinct from 'string'
           or event->>'date' !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
           or jsonb_typeof(event->'allDay') is distinct from 'boolean'
           or jsonb_typeof(event->'start') is distinct from 'string'
           or jsonb_typeof(event->'end') is distinct from 'string'
           or (event->>'start' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
               and not (event->'allDay' = 'true'::jsonb and event->>'start' = ''))
           or (event->>'end' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
               and not (event->'allDay' = 'true'::jsonb and event->>'end' = ''))
           or (event->'allDay' = 'false'::jsonb and event->>'start' >= event->>'end')
           or coalesce(event->>'repeat','') not in ('none','daily','weekly','monthly','yearly','lunar')
           or not (case when jsonb_typeof(event->'members') = 'array' then
               jsonb_array_length(event->'members') between 1 and 4 and not exists (
                   select 1 from jsonb_array_elements(event->'members') as member(slot)
                   where slot not in ('0'::jsonb,'1'::jsonb,'2'::jsonb,'3'::jsonb)
               )
           else false end)
    ) or (
        select count(distinct event->>'id')
        from jsonb_array_elements(p_events) as item(event)
    ) <> event_count then
        raise exception using errcode = '22023', message = 'invalid_family_calendar_events';
    end if;

    update public.family_calendars
    set events = p_events,
        revision = revision + 1,
        updated_at = statement_timestamp()
    where id = p_family_id and revision = p_expected_revision
    returning * into saved;

    if not found then
        raise exception using errcode = '40001', message = 'family_calendar_revision_conflict';
    end if;

    return saved;
end;
$$;

revoke all on function public.save_family_calendar(uuid, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.save_family_calendar(uuid, bigint, jsonb) to authenticated;

commit;
