const gbisBase = 'https://apis.data.go.kr/6410000/';
const routes = {
  stations: 'busstationservice/v2/getBusStationListv2',
  arrivals: 'busarrivalservice/v2/getBusArrivalListv2',
  catalog: 'busstationservice/v2/getBusStationViaRouteListv2'
};

function json(data, status = 200, maxAge = 0) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': maxAge ? 'public, max-age=' + maxAge : 'no-store' }
  });
}

async function gbis(service, secret, query, list) {
  const url = new URL(routes[service], gbisBase);
  url.search = new URLSearchParams({ ...query, serviceKey: decodeURIComponent(secret), format: 'json' });
  const result = await fetch(url, { signal: AbortSignal.timeout(6500), redirect: 'error' });
  if (!result.ok) throw new Error('provider HTTP error');
  const { response } = await result.json();
  const code = String(response?.msgHeader?.resultCode);
  if (code === '4' || code === '04') return [];
  if (code !== '0' && code !== '00') throw new Error('provider response error');
  const entries = response.msgBody?.[list];
  return Array.isArray(entries) ? entries : entries ? [entries] : [];
}

function arrivalMinutes(value) {
  if (value === null || value === undefined || !/^\d+$/.test(String(value).trim())) return null;
  const minutes = Number(value);
  return Number.isSafeInteger(minutes) && minutes <= 1440 ? minutes : null;
}

async function cached(request, context, kind, code, maxAge, load) {
  const key = new URL('/api/bus-arrivals/cache/' + kind, request.url);
  key.searchParams.set('station', code);
  const cache = globalThis.caches?.default;
  const hit = await cache?.match(key.href);
  if (hit) return hit.json();
  const value = await load();
  if (value && cache) context.waitUntil(cache.put(key.href, json(value, 200, maxAge)).catch(() => {}));
  return value;
}

async function busArrivals(request, env, context) {
  const query = new URL(request.url).searchParams;
  const code = query.get('station');
  if (!/^\d{5}$/.test(code ?? '')) return json({ error: 'INVALID_STATION' }, 400);
  const secret = env.GBIS_SERVICE_KEY?.trim();
  if (!secret) return json({ error: 'NOT_CONFIGURED' }, 503);

  try {
    const stop = await cached(request, context, 'station', code, 86400, async () => {
      const matches = await gbis('stations', secret, { keyword: code }, 'busStationList');
      const station = matches.find(row => String(row.mobileNo) === code);
      return station ? { id: String(station.stationId), name: station.stationName, code } : null;
    });
    if (!stop) return json({ error: 'STATION_NOT_FOUND' }, 404);

    if (query.get('view') === 'routes') {
      const catalog = await cached(request, context, 'catalog', code, 600, async () => {
        const rows = await gbis('catalog', secret, { stationId: stop.id }, 'busRouteList');
        const names = rows.map(row => String(row.routeName ?? '').trim().toUpperCase())
          .filter(name => /^[0-9A-Z가-힣-]{1,12}$/.test(name));
        return { stop: { name: stop.name, code }, routes: [...new Set(names)] };
      });
      return json(catalog);
    }


    const snapshot = await cached(request, context, 'snapshot', code, 20, async () => {
      const rows = await gbis('arrivals', secret, { stationId: stop.id }, 'busArrivalList');
      const arrivals = rows.flatMap(row => {
        const route = String(row.routeName ?? '').trim();
        if (!route) return [];
        const minutes = [arrivalMinutes(row.predictTime1), arrivalMinutes(row.predictTime2)]
          .filter(value => value !== null).sort((a, b) => a - b);
        return [{ route, direction: String(row.routeDestName ?? ''), minutes }];
      });
      return { stop: { name: stop.name, code: stop.code }, arrivals, updatedAt: new Date().toISOString() };
    });
    return json(snapshot);
  } catch {
    return json({ error: 'PROVIDER_UNAVAILABLE' }, 502);
  }
}

export default {
  fetch(request, env, context) {
    const path = new URL(request.url).pathname;
    if (path !== '/api/bus-arrivals') return env.ASSETS.fetch(request);
    if (request.method !== 'GET') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
    return busArrivals(request, env, context);
  }
};
