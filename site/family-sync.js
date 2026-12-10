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
          resolve(window.supabase.createClient(config.projectUrl, config.publishableKey));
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
  const open = $('shared-calendar-open');
  const close = $('shared-calendar-close');
  const signOut = $('shared-calendar-sign-out');
  const status = $('shared-calendar-status');
  let familyId = null;
  let viewVersion = 0;
  let sessionUser = null;
  let busy = false;
  let revisionConflict = false;

  function applyView(id, items) {
    familyId = id;
    viewVersion++;
    revisionConflict = false;
    redrawFamily(items ?? read(familyKey, []));
    $('family-calendar-title').textContent = id ? '공유 가족 일정' : '우리 가족 일정';
    $('cal-local-import').hidden = Boolean(id);
    $('cal-local-notice').hidden = Boolean(id);
    $('family-shared-active').hidden = !id;
    close.hidden = !id;
    open.textContent = id ? '공유 일정 새로고침' : '공유 일정 열기';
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
    signIn.hidden = Boolean(userId);
    signOut.hidden = !userId;
    open.hidden = !userId;
  }

  async function loadShared(client) {
    const user = sessionUser;
    const {data: calendars, error} = await client.from('family_calendars').select('id').limit(2);
    if (error) throw error;
    if (!user || user !== sessionUser) return;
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
    if (user !== sessionUser) return;
    applyView(id, items);
    status.textContent = '가족에게 공유되는 일정입니다.';
  }

  $('shared-calendar-enable').onclick = () => useClient(async client => {
    const {data: {session}, error} = await client.auth.getSession();
    if (error) throw error;
    $('shared-calendar-enable').hidden = true;
    showSession(session?.user.id ?? null);
    client.auth.onAuthStateChange((_event, next) => showSession(next?.user.id ?? null));
  });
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
  close.onclick = () => {
    applyView(null);
    status.textContent = '이 기기에 저장한 일정을 표시합니다.';
  };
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
})();
