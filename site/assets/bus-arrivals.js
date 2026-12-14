(() => {
  const byId = id => document.getElementById(id);
  const card = byId('bus-card');
  const form = byId('bus-stop-form');
  const dialog = byId('bus-stop-dialog');
  const configure = byId('bus-configure');
  const refresh = byId('bus-refresh');
  const memberButtons = [...card.querySelectorAll('[data-bus-member]')];
  const modeButtons = [...card.querySelectorAll('[data-bus-mode]')];
  const panels = byId('bus-stop-panels');
  const panelTemplate = byId('bus-stop-template');
  const emptyMessage = byId('bus-empty');
  const settingsGroups = [...form.querySelectorAll('[data-bus-stop-setting]')];
  const visibleMemberFields = [...form.querySelectorAll('[name="bus-visible-member"]')];
  const defaultVisibleMembers = [0, 1];
  const key = 'tw-bus-family-v3';
  const visibilityVersion = 1;
  const seoulTime = { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const timeForMode = new Intl.DateTimeFormat('en-GB', seoulTime);
  const clock = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit' });
  const labels = { home: '집 앞', front: '역 정문 쪽', back: '역 후문 쪽' };
  const stopsByMode = { outbound: ['home'], inbound: ['front', 'back'] };
  const normalizeRoute = name => name.toUpperCase().replace(/^0+(?=\d)/, '');
  const validTime = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value ?? '');
  const validStation = value => /^\d{5}$/.test(value ?? '');
  const validRoutes = value => Array.isArray(value) && value.length <= 5 &&
    value.every(route => typeof route === 'string' && /^[0-9A-Z가-힣-]{1,12}$/.test(route));

  const defaultConfig = () => ({ outboundAt: '06:00', inboundAt: '16:00', stops: {} });

  function validConfig(saved) {
    if (!validTime(saved?.outboundAt) || !validTime(saved?.inboundAt) || saved.outboundAt === saved.inboundAt) return null;
    const stops = Object.fromEntries(Object.keys(labels).flatMap(id => {
      const stop = saved.stops?.[id];
      return validStation(stop?.station) && validRoutes(stop.routes) ? [[id, stop]] : [];
    }));
    return { outboundAt: saved.outboundAt, inboundAt: saved.inboundAt, stops };
  }

  function readFamily() {
    const defaults = names.map(defaultConfig);
    try {
      const savedFamily = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(savedFamily?.members)) {
        const storedVisible = savedFamily.visibilityVersion === visibilityVersion && Array.isArray(savedFamily.visibleMembers) ?
          names.map((_, i) => i).filter(i => savedFamily.visibleMembers.includes(i)) : [];
        const visibleMembers = storedVisible.length ? storedVisible : defaultVisibleMembers;
        return {
          member: visibleMembers.includes(savedFamily.member) ? savedFamily.member : visibleMembers[0],
          members: defaults.map((fallback, i) => validConfig(savedFamily.members[i]) ?? fallback),
          visibleMembers
        };
      }
      const prior = validConfig(JSON.parse(localStorage.getItem('tw-bus-commute-v2')));
      const previous = JSON.parse(localStorage.getItem('tw-bus-stop-v1'));
      if (prior) defaults[0] = prior;
      else if (validStation(previous?.station) && validRoutes(previous.routes)) defaults[0].stops.home = previous;
    } catch {}
    return { member: 0, members: defaults, visibleMembers: defaultVisibleMembers };
  }

  function memberName(index) {
    const name = profiles[index]?.prepName;
    return index >= 2 && typeof name === 'string' && name.trim() ? name.trim().slice(0, 20) : names[index];
  }

  function persistFamily(updated) {
    try {
      localStorage.setItem(key, JSON.stringify({ ...updated, visibilityVersion }));
      return true;
    } catch {
      return false;
    }
  }

  function parseRoutes(value) {
    return [...new Set(value.toUpperCase().split(/[,\s]+/).filter(Boolean))];
  }

  let family = readFamily();
  let config = family.members[family.member];
  let selectedMode = 'auto';
  let displayedMode;
  let displayedStops = [];
  let activeRequest;
  let lastAttempt = 0;
  let visible = false;

  function autoMode() {
    const now = timeForMode.format(new Date());
    const { outboundAt, inboundAt } = config;
    const outbound = outboundAt < inboundAt ?
      now >= outboundAt && now < inboundAt : now >= outboundAt || now < inboundAt;
    return outbound ? 'outbound' : 'inbound';
  }

  function makePanel(id, stop) {
    const panel = panelTemplate.content.firstElementChild.cloneNode(true);
    panel.querySelector('h3').textContent = labels[id];
    panel.querySelector('.bus-stop-summary').textContent = '정류장 ' + stop.station;
    panel.querySelector('a').href = 'https://map.naver.com/p/search/' + encodeURIComponent('버스 정류장 ' + stop.station);
    return { panel, stop };
  }

  function renderView() {
    for (const [index, button] of memberButtons.entries()) {
      button.hidden = !family.visibleMembers.includes(index);
      button.textContent = memberName(index);
      button.setAttribute('aria-pressed', String(index === family.member));
    }
    const mode = selectedMode === 'auto' ? autoMode() : selectedMode;
    for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.busMode === selectedMode));
    byId('bus-auto-direction').textContent = selectedMode === 'auto' ?
      (mode === 'outbound' ? '출근 정류장' : '퇴근 정류장') : '';
    if (mode === displayedMode) return;

    activeRequest?.abort();
    activeRequest = null;
    lastAttempt = 0;
    displayedMode = mode;
    displayedStops = stopsByMode[mode].flatMap(id => config.stops[id] ? [makePanel(id, config.stops[id])] : []);
    panels.replaceChildren(...displayedStops.map(item => item.panel));
    configure.textContent = Object.keys(config.stops).length ? '정류장 변경' : '정류장 등록';
    refresh.disabled = false;
    refresh.hidden = !displayedStops.length;
    emptyMessage.textContent = displayedStops.length ? '' :
      mode === 'outbound' ? '출근할 때 타는 정류장을 등록해 주세요.' : '퇴근할 때 타는 역 앞 정류장을 등록해 주세요.';
  }

  function selectedArrivals(stop, arrivals) {
    if (!stop.routes.length) return arrivals.slice(0, 8);
    return stop.routes.flatMap(route => {
      const exact = arrivals.filter(row => row.route.toUpperCase() === route);
      const matching = exact.length ? exact : arrivals.filter(row => normalizeRoute(row.route) === normalizeRoute(route));
      return matching.length ? matching : [{ route, minutes: [] }];
    });
  }

  function renderSnapshot({ panel, stop }, snapshot) {
    panel.querySelector('.bus-stop-summary').textContent = [snapshot.stop.name, '(' + snapshot.stop.code + ')'].filter(Boolean).join(' ');
    const updatedAt = new Date(snapshot.updatedAt);
    const timestamp = panel.querySelector('time');
    timestamp.dateTime = updatedAt.toISOString();
    timestamp.textContent = clock.format(updatedAt) + ' 기준';
    const lines = selectedArrivals(stop, snapshot.arrivals).map(item => {
      const li = document.createElement('li');
      const route = document.createElement('strong');
      route.textContent = item.route;
      const direction = document.createElement('small');
      direction.textContent = item.direction ? item.direction + ' 방면' : '';
      const arrivals = document.createElement('span');
      arrivals.className = 'bus-arrival-minutes';
      arrivals.textContent = item.minutes.length ?
        item.minutes.map(min => min === 0 ? '곧 도착' : min + '분').join(' · ') : '도착 정보 없음';
      li.append(route, direction, arrivals);
      return li;
    });
    panel.querySelector('ul').replaceChildren(...lines);
    panel.querySelector('[role="status"]').textContent = lines.length ? '' : '현재 도착 정보가 없어요.';
  }

  async function getArrivals(station, signal) {
    const response = await fetch('/api/bus-arrivals?station=' + station, { cache: 'no-store', signal });
    const data = await response.json();
    if (response.ok) return data;
    const messages = {
      NOT_CONFIGURED: '실시간 도착 정보 연결을 기다리고 있어요.',
      STATION_NOT_FOUND: '정류장을 찾을 수 없어요. 번호를 확인해 주세요.'
    };
    return { message: messages[data.error] || '도착 정보를 불러오지 못했어요.' };
  }

  async function update() {
    if (!displayedStops.length || activeRequest) return;
    const request = new AbortController();
    activeRequest = request;
    lastAttempt = Date.now();
    refresh.disabled = true;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    const lookups = new Map();

    await Promise.all(displayedStops.map(async item => {
      const { panel, stop } = item;
      const status = panel.querySelector('[role="status"]');
      status.textContent = '도착 정보 조회 중…';
      let result;
      try {
        if (!lookups.has(stop.station)) lookups.set(stop.station, getArrivals(stop.station, signal));
        result = await lookups.get(stop.station);
        if (activeRequest !== request) return;
        if (!result.message) {
          renderSnapshot(item, result);
          return;
        }
      } catch {
        if (activeRequest !== request) return;
      }
      panel.querySelector('ul').replaceChildren();
      const timestamp = panel.querySelector('time');
      timestamp.textContent = '';
      timestamp.removeAttribute('datetime');
      status.textContent = result?.message || '도착 정보를 불러오지 못했어요.';
    }));
    if (activeRequest === request) {
      activeRequest = null;
      refresh.disabled = false;
    }
  }

  const routeRequests = new Map();

  function clearRouteChoices(group) {
    routeRequests.get(group)?.abort();
    routeRequests.delete(group);
    group.querySelector('[data-bus-route-choices]').replaceChildren();
    group.querySelector('[data-bus-route-status]').textContent = '';
    group.querySelector('[data-bus-load-routes]').disabled = false;
  }

  function showRouteChoices(group, routes) {
    const choices = group.querySelector('[data-bus-route-choices]');
    const field = group.querySelector('[data-bus-routes]');
    const chosen = parseRoutes(field.value).map(normalizeRoute);
    choices.replaceChildren(...routes.map(route => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = route;
      button.setAttribute('aria-pressed', String(chosen.includes(normalizeRoute(route))));
      button.addEventListener('click', () => {
        const current = parseRoutes(field.value);
        const match = current.find(value => normalizeRoute(value) === normalizeRoute(route));
        if (!match && current.length >= 5) {
          group.querySelector('[data-bus-route-status]').textContent = '버스는 최대 다섯 개까지 선택할 수 있어요.';
          return;
        }
        field.value = (match ? current.filter(value => value !== match) : [...current, route]).join(', ');
        button.setAttribute('aria-pressed', String(!match));
        group.querySelector('[data-bus-route-status]').textContent = '';
      });
      return button;
    }));
  }

  for (const group of settingsGroups) {
    const stationField = group.querySelector('[data-bus-station]');
    const routesField = group.querySelector('[data-bus-routes]');
    const load = group.querySelector('[data-bus-load-routes]');
    const status = group.querySelector('[data-bus-route-status]');
    stationField.addEventListener('input', () => clearRouteChoices(group));
    group.querySelector('[data-bus-open-map]').addEventListener('click', () => {
      openBusStopMap(stationField.value.trim(), stop => {
        if (stationField.value.trim() !== stop.code) routesField.value = '';
        stationField.value = stop.code;
        clearRouteChoices(group);
        load.click();
      });
    });
    routesField.addEventListener('input', () => {
      const selected = parseRoutes(routesField.value).map(normalizeRoute);
      for (const button of group.querySelectorAll('[data-bus-route-choices] button')) {
        button.setAttribute('aria-pressed', String(selected.includes(normalizeRoute(button.textContent))));
      }
    });
    load.addEventListener('click', async () => {
      clearRouteChoices(group);
      const station = stationField.value.trim();
      if (!validStation(station)) {
        status.textContent = '정류장 번호 5자리를 먼저 입력해 주세요.';
        return;
      }
      const request = new AbortController();
      routeRequests.set(group, request);
      load.disabled = true;
      status.textContent = '노선 조회 중…';
      try {
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
        const response = await fetch('/api/bus-arrivals?view=routes&station=' + station, { signal });
        const data = await response.json();
        if (routeRequests.get(group) !== request) return;
        if (response.ok) {
          showRouteChoices(group, data.routes);
          status.textContent = data.routes.length ? '' : '이 정류장에 등록된 노선이 없어요.';
        } else {
          status.textContent = data.error === 'STATION_NOT_FOUND' ? '정류장 번호를 확인해 주세요.' :
            '노선 목록을 불러오지 못했어요. 번호를 직접 입력할 수 있어요.';
        }
      } catch {
        if (routeRequests.get(group) === request) status.textContent = '노선 목록을 불러오지 못했어요.';
      } finally {
        if (routeRequests.get(group) === request) {
          routeRequests.delete(group);
          load.disabled = false;
        }
      }
    });
  }
  dialog.addEventListener('close', () => settingsGroups.forEach(clearRouteChoices));

  configure.addEventListener('click', () => {
    byId('bus-stop-title').textContent = memberName(family.member) + ' 버스 설정';
    for (const [index, input] of visibleMemberFields.entries()) {
      input.checked = family.visibleMembers.includes(index);
      input.nextElementSibling.textContent = memberName(index);
    }
    byId('bus-outbound-at').value = config.outboundAt;
    byId('bus-inbound-at').value = config.inboundAt;
    for (const group of settingsGroups) {
      const stop = config.stops[group.dataset.busStopSetting];
      group.querySelector('[data-bus-station]').value = stop?.station ?? '';
      group.querySelector('[data-bus-routes]').value = stop?.routes.join(', ') ?? '';
    }
    byId('bus-form-status').textContent = '';
    openAppDialog(dialog);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const status = byId('bus-form-status');
    const visibleMembers = visibleMemberFields.filter(input => input.checked).map(input => Number(input.value));
    if (!visibleMembers.length) {
      status.textContent = '카드에 표시할 가족을 한 명 이상 선택해 주세요.';
      return;
    }
    const outboundAt = byId('bus-outbound-at').value;
    const inboundAt = byId('bus-inbound-at').value;
    if (!validTime(outboundAt) || !validTime(inboundAt) || outboundAt === inboundAt) {
      status.textContent = '출근과 퇴근의 전환 시간을 다르게 설정해 주세요.';
      return;
    }
    const stops = {};
    for (const group of settingsGroups) {
      const id = group.dataset.busStopSetting;
      const station = group.querySelector('[data-bus-station]').value.trim();
      const routes = parseRoutes(group.querySelector('[data-bus-routes]').value);
      if (!station && !routes.length) continue;
      if (!validStation(station) || !validRoutes(routes)) {
        status.textContent = labels[id] + ' 정류장 번호 5자리와 버스 번호를 최대 다섯 개 입력해 주세요.';
        return;
      }
      stops[id] = { station, routes };
    }
    const updated = { outboundAt, inboundAt, stops };
    const member = visibleMembers.includes(family.member) ? family.member : visibleMembers[0];
    const members = family.members.map((current, index) => index === family.member ? updated : current);
    const next = { member, members, visibleMembers };
    if (!persistFamily(next)) {
      status.textContent = '정류장 설정을 이 기기에 저장하지 못했어요.';
      return;
    }
    if (member !== family.member) selectedMode = 'auto';
    family = next;
    config = family.members[member];
    displayedMode = null;
    dialog.close();
    renderView();
    update();
  });

  for (const [index, button] of memberButtons.entries()) button.addEventListener('click', () => {
    if (family.member === index || !family.visibleMembers.includes(index)) return;
    family = { ...family, member: index };
    persistFamily(family);
    config = family.members[index];
    selectedMode = 'auto';
    displayedMode = null;
    renderView();
    update();
  });
  for (const button of modeButtons) button.addEventListener('click', () => {
    selectedMode = button.dataset.busMode;
    renderView();
    if (Date.now() - lastAttempt >= 60000) update();
  });
  refresh.addEventListener('click', update);
  function syncIfVisible() {
    if (!visible || document.hidden) return;
    renderView();
    if (Date.now() - lastAttempt >= 60000) update();
  }
  renderView();
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      syncIfVisible();
    }).observe(card);
  } else {
    visible = true;
    syncIfVisible();
  }
  document.addEventListener('visibilitychange', syncIfVisible);
  setInterval(syncIfVisible, 30000);
})();
