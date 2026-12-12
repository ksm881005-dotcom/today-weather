begin;

create table public.family_calendars (
    id uuid primary key default gen_random_uuid()
);

create table public.family_calendar_members (
    family_id uuid not null references public.family_calendars(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    primary key (family_id, user_id)
);

create index family_calendar_members_by_user on public.family_calendar_members (user_id, family_id);

create table public.family_calendar_events (
    family_id uuid not null references public.family_calendars(id) on delete cascade,
    id uuid not null,
    revision bigint not null default 1 check (revision > 0),
    updated_at timestamptz not null default now(),
    deleted_at timestamptz,
    title text,
    event_date date,
    all_day boolean,
    starts_at time(0),
    ends_at time(0),
    repeat_rule text,
    member_slots smallint[],
    place text,
    note text,
    kind text,
    reminder_minutes integer,
    primary key (family_id, id),
    constraint family_calendar_event_content check (
        (case when deleted_at is null then
            char_length(btrim(title)) between 1 and 100
            and event_date between date '0001-01-01' and date '9999-12-31'
            and all_day is not null
            and coalesce(starts_at < time '24:00', true)
            and coalesce(ends_at < time '24:00', true)
            and (all_day or (
                starts_at is not null and ends_at is not null and starts_at < ends_at
            ))
            and repeat_rule in ('none', 'daily', 'weekly', 'monthly', 'yearly', 'lunar')
            and case when array_ndims(member_slots) = 1 then
                cardinality(member_slots) between 1 and 4
                and array_position(member_slots, null) is null
                and member_slots <@ array[0, 1, 2, 3]::smallint[]
            else false end
            and char_length(coalesce(place, '')) <= 150
            and char_length(coalesce(note, '')) <= 1000
            and kind in ('normal', 'leave')
            and (kind <> 'leave' or all_day)
            and reminder_minutes in (-1, 0, 30, 60, 1440)
        else
            title is null and event_date is null and all_day is null
            and starts_at is null and ends_at is null
            and repeat_rule is null and member_slots is null
            and place is null and note is null and kind is null and reminder_minutes is null
        end) is true
    )
);

create index family_calendar_events_by_date
on public.family_calendar_events (family_id, event_date, id)
where deleted_at is null;

alter table public.family_calendars enable row level security;
alter table public.family_calendar_members enable row level security;
alter table public.family_calendar_events enable row level security;

revoke all on public.family_calendars, public.family_calendar_members, public.family_calendar_events
from public, anon, authenticated;
grant select on public.family_calendars, public.family_calendar_members, public.family_calendar_events
to authenticated;

create policy "Members can read their own membership"
on public.family_calendar_members for select to authenticated
using (user_id = (select auth.uid()));

create policy "Members can read their family calendars"
on public.family_calendars for select to authenticated
using (
    id in (
        select family_id from public.family_calendar_members
        where user_id = (select auth.uid())
    )
);

create policy "Members can read their family events"
on public.family_calendar_events for select to authenticated
using (
    family_id in (
        select family_id from public.family_calendar_members
        where user_id = (select auth.uid())
    )
);

-- Serialize membership removal against an in-flight write.
create function public.require_family_calendar_member(p_family_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
    perform 1
    from public.family_calendar_members
    where family_id = p_family_id and user_id = auth.uid()
    for key share;

    if not found then
        raise exception using errcode = '42501', message = 'family_calendar_access_denied';
    end if;
end;
$$;

revoke all on function public.require_family_calendar_member(uuid) from public, anon, authenticated;

create function public.save_family_calendar_event(
    p_family_id uuid,
    p_event_id uuid,
    p_expected_revision bigint,
    p_event jsonb
)
returns public.family_calendar_events
language plpgsql
security definer
set search_path = ''
as $$
declare
    event_fields public.family_calendar_events;
    saved public.family_calendar_events;
begin
    perform public.require_family_calendar_member(p_family_id);

    if p_event_id is null or p_expected_revision < 1
       or jsonb_typeof(p_event) is distinct from 'object'
       or octet_length(p_event::text) > 16384 then
        raise exception using errcode = '22023', message = 'invalid_family_calendar_event';
    end if;

    select title, event_date, all_day, starts_at, ends_at, repeat_rule, member_slots,
           place, note, kind, reminder_minutes
    into event_fields.title, event_fields.event_date, event_fields.all_day, event_fields.starts_at,
         event_fields.ends_at, event_fields.repeat_rule, event_fields.member_slots, event_fields.place,
         event_fields.note, event_fields.kind, event_fields.reminder_minutes
    from jsonb_to_record(p_event) as input(
        title text, event_date date, all_day boolean, starts_at time(0), ends_at time(0),
        repeat_rule text, member_slots smallint[], place text, note text, kind text,
        reminder_minutes integer
    );

    if p_expected_revision is null then
        insert into public.family_calendar_events (
            family_id, id, title, event_date, all_day, starts_at, ends_at,
            repeat_rule, member_slots, place, note, kind, reminder_minutes
        ) values (
            p_family_id, p_event_id, event_fields.title, event_fields.event_date,
            event_fields.all_day, event_fields.starts_at, event_fields.ends_at,
            event_fields.repeat_rule, event_fields.member_slots, event_fields.place,
            event_fields.note, event_fields.kind, event_fields.reminder_minutes
        )
        on conflict (family_id, id) do nothing
        returning * into saved;
    else
        update public.family_calendar_events
        set title = event_fields.title,
            event_date = event_fields.event_date,
            all_day = event_fields.all_day,
            starts_at = event_fields.starts_at,
            ends_at = event_fields.ends_at,
            repeat_rule = event_fields.repeat_rule,
            member_slots = event_fields.member_slots,
            place = event_fields.place,
            note = event_fields.note,
            kind = event_fields.kind,
            reminder_minutes = event_fields.reminder_minutes,
            revision = revision + 1,
            updated_at = statement_timestamp()
        where family_id = p_family_id and id = p_event_id
          and revision = p_expected_revision and deleted_at is null
        returning * into saved;
    end if;

    if not found then
        raise exception using errcode = 'PT409', message = 'family_calendar_event_conflict';
    end if;

    return saved;
end;
$$;

create function public.delete_family_calendar_event(
    p_family_id uuid,
    p_event_id uuid,
    p_expected_revision bigint
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform public.require_family_calendar_member(p_family_id);

    -- Retain the ID so a delayed create request cannot bring an event back.
    -- Remove the event content from the live table.
    update public.family_calendar_events
    set deleted_at = statement_timestamp(),
        updated_at = statement_timestamp(),
        revision = revision + 1,
        title = null, event_date = null, all_day = null, starts_at = null, ends_at = null,
        repeat_rule = null, member_slots = null, place = null, note = null,
        kind = null, reminder_minutes = null
    where family_id = p_family_id and id = p_event_id
      and revision = p_expected_revision and deleted_at is null;

    if not found then
        raise exception using errcode = 'PT409', message = 'family_calendar_event_conflict';
    end if;
end;
$$;

revoke all on function public.save_family_calendar_event(uuid, uuid, bigint, jsonb),
                       public.delete_family_calendar_event(uuid, uuid, bigint)
from public, anon, authenticated;

grant execute on function public.save_family_calendar_event(uuid, uuid, bigint, jsonb),
                          public.delete_family_calendar_event(uuid, uuid, bigint)
to authenticated;

commit;
