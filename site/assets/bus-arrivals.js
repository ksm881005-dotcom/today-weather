(() => {
  const byId = id => document.getElementById(id);
  const card = byId('bus-card');
  const form = byId('bus-stop-form');
  const dialog = byId('bus-stop-dialog');
  const stationField = byId('bus-station');
  const routesField = byId('bus-routes');
  const configure = byId('bus-configure');
  const refresh = byId('bus-refresh');
  const status = byId('bus-status');
  const summary = byId('bus-stop-summary');
  const list = byId('bus-arrival-list');
  const timestamp = byId('bus-updated');
  const map = byId('bus-map');
  const key = 'tw-bus-stop-v1';
  const clock = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit' });
  const normalizeRoute = name => name.toUpperCase().replace(/^0+(?=\d)/, '');
  let config;
  try {
    const value = JSON.parse(localStorage.getItem(key));
    if (/^\d{5}$/.test(value?.station) && Array.isArray(value.routes) && value.routes.every(r => typeof r === 'string')) {
      config = value;
    }
  } catch {}

  let activeRequest;
  let lastAttempt = 0;
  let visible = false;

  function renderConfig() {
    configure.textContent = config ? '정류장 변경' : '정류장 등록';
    refresh.hidden = !config;
    map.hidden = !config;
    summary.textContent = config ? '정류장 ' + config.station : '';
    if (config) map.href = 'https://map.naver.com/p/search/' + encodeURIComponent('버스 정류장 ' + config.station);
  }

  function selectedArrivals(arrivals) {
    if (!config.routes.length) return arrivals.slice(0, 8);
    return config.routes.flatMap(route => {
      const exact = arrivals.filter(row => row.route.toUpperCase() === route);
      const matching = exact.length ? exact : arrivals.filter(row => normalizeRoute(row.route) === normalizeRoute(route));
      return matching.length ? matching : [{ route, minutes: [] }];
    });
  }

  function renderSnapshot(snapshot) {
    summary.textContent = [snapshot.stop.name, '(' + snapshot.stop.code + ')'].filter(Boolean).join(' ');
    const updatedAt = new Date(snapshot.updatedAt);
    timestamp.dateTime = updatedAt.toISOString();
    timestamp.textContent = clock.format(updatedAt) + ' 기준';
    const lines = selectedArrivals(snapshot.arrivals).map(item => {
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
    list.replaceChildren(...lines);
    status.textContent = lines.length ? '' : '현재 도착 정보가 없어요.';
  }

  async function update() {
    if (!config || activeRequest) return;
    const request = new AbortController();
    activeRequest = request;
    lastAttempt = Date.now();
    refresh.disabled = true;
    status.textContent = '도착 정보 조회 중…';
    try {
      const response = await fetch('/api/bus-arrivals?station=' + config.station, {
        cache: 'no-store',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)])
      });
      const data = await response.json();
      if (activeRequest !== request) return;
      if (response.ok) {
        renderSnapshot(data);
      } else {
        const messages = {
          NOT_CONFIGURED: '실시간 도착 정보 연결을 기다리고 있어요.',
          STATION_NOT_FOUND: '정류장을 찾을 수 없어요. 번호를 확인해 주세요.'
        };
        throw new Error(messages[data.error] || '도착 정보를 불러오지 못했어요.');
      }
    } catch (error) {
      if (activeRequest !== request) return;
      list.replaceChildren();
      timestamp.textContent = '';
      timestamp.removeAttribute('datetime');
      status.textContent = error instanceof SyntaxError || error instanceof TypeError || error instanceof DOMException ?
        '도착 정보를 불러오지 못했어요.' : error.message;
    } finally {
      if (activeRequest === request) {
        activeRequest = null;
        refresh.disabled = false;
      }
    }
  }

  configure.addEventListener('click', () => {
    stationField.value = config?.station ?? '';
    routesField.value = config?.routes.join(', ') ?? '';
    byId('bus-form-status').textContent = '';
    openAppDialog(dialog);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const station = stationField.value.trim();
    const routes = [...new Set(routesField.value.toUpperCase().split(/[,\s]+/).filter(Boolean))];
    if (!/^\d{5}$/.test(station) || routes.length > 5 || routes.some(route => !/^[0-9A-Z가-힣-]{1,12}$/.test(route))) {
      byId('bus-form-status').textContent = '정류장 번호 5자리와 버스 번호를 최대 다섯 개 입력해 주세요.';
      return;
    }
    try {
      localStorage.setItem(key, JSON.stringify({ station, routes }));
    } catch {
      byId('bus-form-status').textContent = '정류장을 이 기기에 저장하지 못했어요.';
      return;
    }
    activeRequest?.abort();
    activeRequest = null;
    config = { station, routes };
    list.replaceChildren();
    timestamp.textContent = '';
    timestamp.removeAttribute('datetime');
    dialog.close();
    renderConfig();
    update();
  });

  refresh.addEventListener('click', update);
  renderConfig();
  function updateIfDue() {
    if (visible && !document.hidden && Date.now() - lastAttempt >= 60000) update();
  }
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      updateIfDue();
    }).observe(card);
  } else {
    visible = true;
    updateIfDue();
  }
  document.addEventListener('visibilitychange', updateIfDue);
})();
