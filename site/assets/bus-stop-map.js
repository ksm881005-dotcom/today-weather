const openBusStopMap = (() => {
  const dialog = document.getElementById('bus-stop-map');
  const form = document.getElementById('bus-map-search');
  const input = document.getElementById('bus-map-query');
  const status = document.getElementById('bus-map-status');
  const results = document.getElementById('bus-map-results');
  const canvas = document.getElementById('bus-map-canvas');
  const nearby = document.getElementById('bus-map-nearby');
  const locate = document.getElementById('bus-map-locate');
  const cdn = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/';
  let library;
  let map;
  let markers;
  let chooseStop;
  let activeRequest;
  let opening = 0;

  function leaflet() {
    if (library) return library;
    library = new Promise((resolve, reject) => {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = cdn + 'leaflet.css';
      css.integrity = 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=';
      css.crossOrigin = 'anonymous';
      const script = document.createElement('script');
      script.src = cdn + 'leaflet.js';
      script.integrity = 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=';
      script.crossOrigin = 'anonymous';
      script.onload = () => resolve(window.L);
      script.onerror = () => {
        css.remove();
        script.remove();
        library = null;
        reject(new Error('Map unavailable'));
      };
      document.head.append(css, script);
    });
    return library;
  }

  async function initializeMap() {
    if (map) {
      map.invalidateSize();
      return;
    }
    const L = await leaflet();
    if (!dialog.open || map) return;
    map = L.map(canvas, { minZoom: 10, maxZoom: 19 }).setView([places[0].lat, places[0].lon], 16);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);
    markers = L.layerGroup().addTo(map);
    nearby.disabled = false;
    locate.disabled = !navigator.geolocation;
  }

  function select(stop) {
    const handler = chooseStop;
    dialog.close();
    handler?.(stop);
  }

  function renderStops(stops, fit) {
    markers?.clearLayers();
    results.replaceChildren();
    for (const stop of stops) {
      const description = stop.name + ' (' + stop.code + ')';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = description;
      button.addEventListener('click', () => select(stop));
      results.append(button);
      if (map) {
        const L = window.L;
        const marker = L.marker([stop.lat, stop.lon], {
          icon: L.divIcon({ className: 'bus-map-pin', iconSize: [26, 26], iconAnchor: [13, 13] }),
          title: description
        }).addTo(markers);
        marker.getElement().setAttribute('aria-label', description);
        marker.on('click', () => select(stop));
      }
    }
    if (fit && map && stops.length) map.fitBounds(stops.map(stop => [stop.lat, stop.lon]), { padding: [22, 22], maxZoom: 17 });
  }

  async function lookup(params, fit) {
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    status.textContent = '정류장 검색 중…';
    try {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(9000)]);
      const response = await fetch('/api/bus-arrivals?' + new URLSearchParams(params), { signal });
      const data = await response.json();
      if (activeRequest !== request || !dialog.open) return;
      if (!response.ok) {
        renderStops([], false);
        status.textContent = data.error === 'NOT_CONFIGURED' ? '경기도 버스 데이터 연결 후 정류장을 선택할 수 있어요.' :
          data.error === 'INVALID_SEARCH' ? '정류장 이름이나 번호를 확인해 주세요.' : '정류장을 불러오지 못했어요.';
        return;
      }
      renderStops(data.stops, fit);
      status.textContent = data.stops.length ? '' : '이 주변에 조회된 정류장이 없어요.';
    } catch {
      if (activeRequest === request && dialog.open) status.textContent = '정류장을 불러오지 못했어요.';
    } finally {
      if (activeRequest === request) activeRequest = null;
    }
  }

  function searchNearby() {
    if (!map) return;
    if (map.getZoom() < 15) {
      status.textContent = '정류장을 보려면 지도를 조금 확대해 주세요.';
      return;
    }
    const { lat, lng } = map.getCenter();
    lookup({ view: 'nearby', lat: lat.toFixed(3), lon: lng.toFixed(3) }, false);
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const q = input.value.trim();
    if (q.length < 2) {
      status.textContent = '정류장 이름을 두 글자 이상 입력해 주세요.';
      return;
    }
    lookup({ view: 'search', q }, true);
  });
  nearby.addEventListener('click', searchNearby);
  locate.addEventListener('click', () => {
    if (!map || !navigator.geolocation) return;
    const current = opening;
    status.textContent = '현재 위치 확인 중…';
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (!dialog.open || current !== opening) return;
      map.setView([coords.latitude, coords.longitude], 16);
      searchNearby();
    }, () => {
      if (dialog.open && current === opening) status.textContent = '현재 위치를 확인하지 못했어요. 지도를 움직이거나 이름으로 검색해 주세요.';
    }, { maximumAge: 60000, timeout: 8000 });
  });
  dialog.addEventListener('close', () => {
    activeRequest?.abort();
    activeRequest = null;
    chooseStop = null;
  });

  return async (station, handler) => {
    const current = ++opening;
    chooseStop = handler;
    input.value = station;
    renderStops([], false);
    status.textContent = '지도 불러오는 중…';
    openAppDialog(dialog);
    try {
      await initializeMap();
    } catch {
      if (current === opening && dialog.open) status.textContent = '지도를 불러오지 못했어요. 이름이나 번호로 검색할 수 있어요.';
    }
    if (current !== opening || !dialog.open) return;
    if (station) await lookup({ view: 'search', q: station }, true);
    else searchNearby();
  };
})();
