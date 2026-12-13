(() => {
  const byId = id => document.getElementById(id);
  const card = byId('bus-card');
  const form = byId('bus-stop-form');
  const dialog = byId('bus-stop-dialog');
  const configure = byId('bus-configure');
  const refresh = byId('bus-refresh');
  const modeButtons = [...card.querySelectorAll('[data-bus-mode]')];
  const panels = byId('bus-stop-panels');
  const panelTemplate = byId('bus-stop-template');
  const emptyMessage = byId('bus-empty');
  const settingsGroups = [...form.querySelectorAll('[data-bus-stop-setting]')];
  const key = 'tw-bus-commute-v2';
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

  function readConfig() {
    const fallback = { outboundAt: '06:00', inboundAt: '16:00', stops: {} };
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (validTime(saved?.outboundAt) && validTime(saved?.inboundAt) && saved.outboundAt !== saved.inboundAt) {
        const stops = Object.fromEntries(Object.keys(labels).flatMap(id => {
          const stop = saved.stops?.[id];
          return validStation(stop?.station) && validRoutes(stop.routes) ? [[id, stop]] : [];
        }));
        return { outboundAt: saved.outboundAt, inboundAt: saved.inboundAt, stops };
      }
      const previous = JSON.parse(localStorage.getItem('tw-bus-stop-v1'));
      if (validStation(previous?.station) && validRoutes(previous.routes)) fallback.stops.home = previous;
    } catch {}
    return fallback;
  }

  let config = readConfig();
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

  configure.addEventListener('click', () => {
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
      const routes = [...new Set(group.querySelector('[data-bus-routes]').value.toUpperCase().split(/[,\s]+/).filter(Boolean))];
      if (!station && !routes.length) continue;
      if (!validStation(station) || !validRoutes(routes)) {
        status.textContent = labels[id] + ' 정류장 번호 5자리와 버스 번호를 최대 다섯 개 입력해 주세요.';
        return;
      }
      stops[id] = { station, routes };
    }
    try {
      const updated = { outboundAt, inboundAt, stops };
      localStorage.setItem(key, JSON.stringify(updated));
      config = updated;
    } catch {
      status.textContent = '정류장 설정을 이 기기에 저장하지 못했어요.';
      return;
    }
    displayedMode = null;
    dialog.close();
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
