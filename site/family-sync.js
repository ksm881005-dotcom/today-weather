(() => {
  const config = document.currentScript.dataset;
  if (!config.publishableKey?.startsWith('sb_publishable_') || !config.projectUrl) return;

  let sdk;
  function getClient() {
    sdk ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js';
      script.integrity = 'sha384-52qrr4g2otI6DO3GY9aVkrMvpcIQmZsUFXzMF3SqV/x7cWDxfdXmNBaNj1lio1MV';
      script.crossOrigin = 'anonymous';
      script.onload = () => {
        try {
          resolve(window.supabase.createClient(config.projectUrl, config.publishableKey, {
            auth: { flowType: 'pkce', detectSessionInUrl: false }
          }));
        } catch (error) {
          reject(error);
        }
      };
      script.onerror = () => reject(Error('로그인 서비스를 불러오지 못했습니다.'));
      document.head.append(script);
    }).catch(error => {
      sdk = null;
      throw error;
    });
    return sdk;
  }

  const columns = 'id,revision,title,event_date,all_day,starts_at,ends_at,repeat_rule,member_slots,place,note,kind,reminder_minutes';

  function eventFromRow(row) {
    return {
      id: row.id,
      revision: row.revision,
      title: row.title,
      date: row.event_date,
      allDay: row.all_day,
      start: row.starts_at?.slice(0, 5) ?? '',
      end: row.ends_at?.slice(0, 5) ?? '',
      repeat: row.repeat_rule,
      members: row.member_slots,
      place: row.place ?? '',
      note: row.note ?? '',
      kind: row.kind,
      remind: row.reminder_minutes
    };
  }

  const panel = $('shared-calendar-panel');
  const signIn = $('shared-calendar-sign-in');
  const emailOptions = $('shared-calendar-email-options');
  const retrySession = $('shared-calendar-enable');
  const open = $('shared-calendar-open');
  const signOut = $('shared-calendar-sign-out');
  const status = $('shared-calendar-status');
  const google = $('shared-calendar-google');
  const inviteForm = $('shared-calendar-invite-form');
  const inviteResult = $('shared-calendar-invite-result');
  const inviteStorageKey = 'tw-family-invite-v1';
  const landing = new URL(location.href);
  const incomingInvite = new URLSearchParams(landing.hash.slice(1)).get('family-invite');
  const authCallback = landing.searchParams.has('code') || landing.searchParams.has('error');
  const validInvite = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  let inviteToken = null;
  let authListenerStarted = false;
  let familyId = null;
  let viewVersion = 0;
  let sessionUser = null;
  let busy = false;
  let revisionConflict = false;

  function updateInviteControls() {
    google.hidden = Boolean(sessionUser) && !inviteToken;
    $('shared-calendar-google-label').textContent = inviteToken ? '초대받은 Google 계정으로 참여' : 'Google로 로그인';
    $('shared-calendar-dismiss-invite').hidden = !inviteToken;
    inviteForm.hidden = !familyId || Boolean(inviteToken);
  }

  function applyView(id, items) {
    familyId = id;
    viewVersion++;
    revisionConflict = false;
    redrawFamily(items ?? read(familyKey, []));
    $('family-calendar-title').textContent = id ? '공유 가족 일정' : '우리 가족 일정';
    $('cal-local-import').hidden = Boolean(id);
    $('cal-local-notice').hidden = Boolean(id);
    $('family-shared-active').hidden = !id;
    $('shared-calendar-switch').hidden = !id;
    open.textContent = id ? '공유 일정 새로고침' : '공유 일정 열기';
    inviteResult.hidden = true;
    $('shared-calendar-invite-url').value = '';
    updateInviteControls();
  }

  async function useClient(action) {
    if (busy) return;
    busy = true;
    panel.inert = true;
    try {
      const client = await getClient();
      await action(client);
    } catch (error) {
      status.textContent = '공유 일정에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.';
    } finally {
      panel.inert = false;
      busy = false;
    }
  }

  function showSession(userId) {
    if (userId !== sessionUser && familyId) {
      if ($('family-edit-dialog').open) $('family-edit-dialog').close();
      applyView(null);
    }
    sessionUser = userId;
    emailOptions.hidden = Boolean(userId || inviteToken);
    if (emailOptions.hidden) emailOptions.open = false;
    signOut.hidden = !userId;
    open.hidden = !userId;
    updateInviteControls();
  }

  async function loadShared(client) {
    const user = sessionUser;
    const version = viewVersion;
    const {data: calendars, error} = await client.from('family_calendars').select('id').limit(2);
    if (error) throw error;
    if (!user || user !== sessionUser || version !== viewVersion) return;
    if (calendars.length !== 1) {
      applyView(null);
      status.textContent = calendars.length ? '계정에 여러 가족 달력이 연결되어 있습니다.' : '이 계정은 아직 가족으로 등록되지 않았습니다.';
      return;
    }
    const id = calendars[0].id;
    const items = [];
    let afterId;
    for (;;) {
      const query = client.from('family_calendar_events')
        .select(columns).eq('family_id', id).is('deleted_at', null)
        .order('id').limit(500);
      if (afterId) query.gt('id', afterId);
      const {data: rows, error: readError} = await query;
      if (readError) throw readError;
      items.push(...rows.map(eventFromRow));
      if (rows.length < 500) break;
      afterId = rows.at(-1).id;
    }
    if (user !== sessionUser || version !== viewVersion) return;
    applyView(id, items);
    status.textContent = '가족에게 공유되는 일정입니다.';
  }

  async function initializeSession(client) {
    const {data: {session}, error} = await client.auth.getSession();
    if (error) throw error;
    retrySession.hidden = true;
    showSession(session?.user.id ?? null);
    if (!authListenerStarted) {
      authListenerStarted = true;
      client.auth.onAuthStateChange((_event, next) => showSession(next?.user.id ?? null));
    }
  }

  retrySession.onclick = () => useClient(initializeSession);
  panel.addEventListener('toggle', () => {
    if (!panel.open || authListenerStarted || busy) return;
    retrySession.hidden = false;
    void useClient(initializeSession);
  });
  google.onclick = () => useClient(async client => {
    if (inviteToken) sessionStorage.setItem(inviteStorageKey, inviteToken);
    else sessionStorage.removeItem(inviteStorageKey);
    const {error} = await client.auth.signInWithOAuth({provider: 'google', options: {
      redirectTo: new URL(location.pathname, location.origin).href,
      queryParams: {prompt: 'select_account'}
    }});
    if (error) throw error;
  });

  function clearInvite() {
    inviteToken = null;
    sessionStorage.removeItem(inviteStorageKey);
    showSession(sessionUser);
  }

  async function acceptInvite(client) {
    const {error} = await client.rpc('accept_family_calendar_invite', {p_token: inviteToken});
    if (error) {
      if (error.code === 'PT409') status.textContent = '이 Google 계정은 이미 다른 가족 달력에 연결되어 있습니다.';
      else if (error.code === 'PT403') status.textContent = '초대받은 이메일과 같은 Google 계정을 선택해 주세요. 맞는 계정이라면 새 초대 링크를 요청해 주세요.';
      else throw error;
      return;
    }
    clearInvite();
    await loadShared(client);
    if (familyId) status.textContent = '가족 달력에 참여했습니다.';
  }

  $('shared-calendar-dismiss-invite').onclick = () => {
    clearInvite();
    status.textContent = '초대 화면을 닫았습니다.';
  };

  inviteForm.onsubmit = event => {
    event.preventDefault();
    if (!familyId) return;
    void useClient(async client => {
      const {data: token, error} = await client.rpc('create_family_calendar_invite', {
        p_family_id: familyId,
        p_email: $('shared-calendar-invite-email').value.trim()
      });
      if (error) throw error;
      const link = new URL(location.pathname, location.origin);
      link.hash = new URLSearchParams({'family-invite': token}).toString();
      $('shared-calendar-invite-url').value = link.href;
      inviteResult.hidden = false;
      status.textContent = '초대 링크를 만들었습니다. 3일 안에 한 번 사용할 수 있습니다.';
    });
  };
  $('shared-calendar-invite-copy').onclick = async () => {
    const input = $('shared-calendar-invite-url');
    try {
      await navigator.clipboard.writeText(input.value);
      status.textContent = '초대 링크를 복사했습니다.';
    } catch {
      input.select();
      status.textContent = '선택한 주소를 복사해 주세요.';
    }
  };
  signIn.onsubmit = event => {
    event.preventDefault();
    void useClient(async client => {
      const {data, error} = await client.auth.signInWithPassword({
        email: $('shared-calendar-email').value.trim(),
        password: $('shared-calendar-password').value
      });
      $('shared-calendar-password').value = '';
      if (error) {
        status.textContent = '이메일과 비밀번호를 확인해 주세요.';
        return;
      }
      showSession(data.user.id);
      await loadShared(client);
    });
  };
  open.onclick = () => useClient(loadShared);
  function showDeviceCalendar() {
    applyView(null);
    status.textContent = '이 기기에 저장한 일정을 표시합니다.';
  }
  $('shared-calendar-close').onclick = showDeviceCalendar;
  $('home-device-calendar').onclick = showDeviceCalendar;
  signOut.onclick = () => useClient(async client => {
    const {error} = await client.auth.signOut({scope: 'local'});
    if (error) throw error;
    showSession(null);
    status.textContent = '로그아웃했습니다.';
  });

  window.familyCalendarSync = {
    get active() { return Boolean(familyId); },
    get viewVersion() { return viewVersion; },
    async write(entry, id, expectedRevision) {
      if (busy) throw Error('공유 일정을 불러오는 중입니다. 잠시 후 다시 시도해 주세요.');
      if (revisionConflict) throw Error('편집을 닫고 공유 일정을 다시 불러와 주세요.');
      const client = await getClient();
      const target = familyId;
      const user = sessionUser;
      const params = {p_family_id: target, p_event_id: id, p_expected_revision: expectedRevision};
      const request = entry ? client.rpc('save_family_calendar_event', {
        ...params,
        p_event: {
          title: entry.title, event_date: entry.date, all_day: entry.allDay,
          starts_at: entry.start || null, ends_at: entry.end || null, repeat_rule: entry.repeat,
          member_slots: entry.members, place: entry.place, note: entry.note,
          kind: entry.kind, reminder_minutes: entry.remind
        }
      }) : client.rpc('delete_family_calendar_event', params);
      const {data: saved, error} = await request;
      if (target !== familyId || user !== sessionUser) throw Error('가족 일정에 다시 로그인해 주세요.');
      if (error?.code === 'PT409') {
        revisionConflict = true;
        throw Error('이 일정이 이미 변경되었습니다. 입력한 내용을 확인한 뒤 편집을 닫고 공유 일정을 새로고침해 주세요.');
      }
      if (error?.code === '42501') throw Error('가족 일정에 대한 접근 권한을 확인해 주세요.');
      if (error) throw Error('공유 일정 저장을 확인하지 못했습니다. 다시 시도해 주세요.');
      if (!entry) return null;
      const row = Array.isArray(saved) ? saved[0] : saved;
      if (!row || row.id !== id) throw Error('저장 결과를 확인하지 못했습니다. 공유 일정을 새로고침해 주세요.');
      return eventFromRow(row);
    }
  };
  panel.hidden = false;
  $('calendar-preview-notice').hidden = !location.hostname.endsWith('.oneuleottae.pages.dev');

  const pendingInvite = incomingInvite || sessionStorage.getItem(inviteStorageKey);
  if (incomingInvite || authCallback || pendingInvite) {
    if (validInvite.test(pendingInvite ?? '')) inviteToken = pendingInvite;
    if (incomingInvite && inviteToken) sessionStorage.setItem(inviteStorageKey, inviteToken);
    const authCode = landing.searchParams.get('code');
    const authFailed = landing.searchParams.has('error');
    for (const key of ['code', 'error', 'error_code', 'error_description']) landing.searchParams.delete(key);
    if (incomingInvite) landing.hash = '';
    history.replaceState(history.state, '', landing);
    openCalendar();
    panel.open = true;
    retrySession.hidden = false;
    void useClient(async client => {
      const exchange = authCode && await client.auth.exchangeCodeForSession(authCode);
      await initializeSession(client);
      if (authFailed || (authCode && !exchange?.data?.session)) status.textContent = 'Google 로그인을 완료하지 못했습니다. 다시 시도해 주세요.';
      else if (exchange && inviteToken) await acceptInvite(client);
      else if (exchange) await loadShared(client);
      else if (inviteToken) status.textContent = '초대받은 이메일의 Google 계정으로 로그인해 주세요.';
      else status.textContent = '초대 링크를 확인해 주세요.';
    });
  }
})();
