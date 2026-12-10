begin;

create table public.family_calendar_invites (
    family_id uuid not null,
    email text not null,
    invited_by uuid not null,
    token_hash bytea not null unique,
    expires_at timestamptz not null,
    accepted_at timestamptz,
    primary key (family_id, email),
    foreign key (family_id, invited_by)
        references public.family_calendar_members(family_id, user_id) on delete cascade
);

alter table public.family_calendar_invites enable row level security;
revoke all on public.family_calendar_invites from public, anon, authenticated;

create function public.create_family_calendar_invite(p_family_id uuid, p_email text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    invite_email text := lower(btrim(p_email));
    invite_token uuid := gen_random_uuid();
begin
    perform public.require_family_calendar_member(p_family_id);

    if invite_email is null or char_length(invite_email) > 254
       or invite_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
        raise exception using errcode = '22023', message = 'invalid_invite_email';
    end if;

    insert into public.family_calendar_invites (family_id, email, invited_by, token_hash, expires_at)
    values (p_family_id, invite_email, auth.uid(),
            sha256(convert_to(invite_token::text, 'UTF8')), now() + interval '3 days')
    on conflict (family_id, email) do update
    set invited_by = excluded.invited_by,
        token_hash = excluded.token_hash,
        expires_at = excluded.expires_at,
        accepted_at = null;

    return invite_token;
end;
$$;

create function public.accept_family_calendar_invite(p_token uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
    account_email text;
    invited_family uuid;
begin
    -- Lock the account so two concurrent invitations cannot enroll it in two households.
    select lower(u.email)
    into account_email
    from auth.users as u
    where u.id = caller and u.email_confirmed_at is not null
      and exists (
          select 1 from auth.identities as identity
          where identity.user_id = u.id and identity.provider = 'google'
            and lower(identity.identity_data->>'email') = lower(u.email)
      )
    for update of u;

    if not found then
        raise exception using errcode = 'PT403', message = 'invite_requires_google_account';
    end if;

    update public.family_calendar_invites
    set accepted_at = statement_timestamp()
    where token_hash = sha256(convert_to(p_token::text, 'UTF8'))
      and email = account_email and expires_at > statement_timestamp()
      and accepted_at is null
    returning family_id into invited_family;

    if not found then
        raise exception using errcode = 'PT403', message = 'invite_unavailable';
    end if;

    if exists (
        select 1 from public.family_calendar_members
        where user_id = caller and family_id <> invited_family
    ) then
        raise exception using errcode = 'PT409', message = 'already_in_another_family';
    end if;

    insert into public.family_calendar_members (family_id, user_id)
    values (invited_family, caller)
    on conflict do nothing;

    return invited_family;
end;
$$;

revoke all on function public.create_family_calendar_invite(uuid, text),
                       public.accept_family_calendar_invite(uuid)
from public, anon, authenticated;
grant execute on function public.create_family_calendar_invite(uuid, text),
                          public.accept_family_calendar_invite(uuid)
to authenticated;

commit;
