// Regenerate the sky event data in site/index.html with Astronomy Engine 2.1.19.
// Run: node scripts/generate-lunar-events.cjs /path/to/astronomy-engine/astronomy.js
const { resolve } = require('node:path');
const astronomy = require(resolve(process.argv[2]));
const first = new Date('2020-01-01T00:00:00Z');
const last = new Date('2051-01-01T00:00:00Z');
const minute = 60_000;
const day = 1440 * minute;

const supermoonMinutes = [], micromoonMinutes = [], blueMoonMinutes = [];
let previousMonth;
for (let full = astronomy.SearchMoonPhase(180, first, 40); full.date < last;
     full = astronomy.SearchMoonPhase(180, new Date(+full.date + day), 40)) {
  const { x, y, z } = astronomy.GeoMoon(full);
  const distance = Math.hypot(x, y, z) * astronomy.KM_PER_AU;
  const time = Math.round(+full.date / minute);
  const month = new Date(+full.date + 9 * 60 * minute).toISOString().slice(0, 7);
  if (distance <= 360_000) supermoonMinutes.push(time);
  if (distance >= 405_000) micromoonMinutes.push(time);
  if (month === previousMonth) blueMoonMinutes.push(time);
  previousMonth = month;
}

// Earth shadow projected relative to the Moon in units of the Moon's radius.
function moonPosition(date) {
  const rotation = astronomy.Rotation_EQJ_EQD(date);
  const moon = astronomy.EquatorFromVector(astronomy.RotateVector(rotation, astronomy.GeoMoon(date)));
  const sun = astronomy.GeoVector(astronomy.Body.Sun, date, true);
  const antisolar = new astronomy.Vector(-sun.x, -sun.y, -sun.z, sun.t);
  const shadow = astronomy.EquatorFromVector(astronomy.RotateVector(rotation, antisolar));
  const angle = (astronomy.SiderealTime(date) - moon.ra) * 15;
  const radians = Math.PI / 180;
  const moonRadius = 1737.4;
  const angularScale = radians * moon.dist * astronomy.KM_PER_AU / moonRadius;
  const deltaRA = ((shadow.ra - moon.ra + 36) % 24 - 12) * 15;
  const x = deltaRA * Math.cos(moon.dec * radians) * angularScale;
  const y = (moon.dec - shadow.dec) * angularScale;
  const moonToSunScale = moon.dist / shadow.dist;
  // Match Astronomy Engine 2.1.19's shadow model with the atmosphere included.
  const earthRadius = 6371 + 88;
  const sunRadius = 695700;
  const umbra = (earthRadius - moonToSunScale * (sunRadius - earthRadius)) / moonRadius;
  const penumbra = (earthRadius + moonToSunScale * (sunRadius + earthRadius)) / moonRadius;
  return [angle, moon.dec, x, y, umbra, penumbra].map(value => Number(value.toFixed(4)));
}

const lunarEclipses = [];
for (let eclipse = astronomy.SearchLunarEclipse(first); eclipse.peak.date < last;
     eclipse = astronomy.NextLunarEclipse(eclipse.peak)) {
  const peak = +eclipse.peak.date;
  const [penum, partial, total] = [eclipse.sd_penum, eclipse.sd_partial, eclipse.sd_total].map(duration => Math.round(duration * minute));
  const [startAngle, startDec, startX, startY] = moonPosition(new Date(peak - penum));
  const [endAngle, endDec, endX, endY] = moonPosition(new Date(peak + penum));
  const [, , peakX, peakY, umbra, penumbra] = moonPosition(new Date(peak));
  const angleChange = Number(((endAngle - startAngle + 360) % 360).toFixed(3));
  lunarEclipses.push([peak, penum, partial, total, startAngle, angleChange, startDec, endDec, startX, startY, peakX, peakY, endX, endY, umbra, penumbra]);
}

const solarEclipseMinutes = [];
for (let eclipse = astronomy.SearchGlobalSolarEclipse(first); eclipse.peak.date < last;
     eclipse = astronomy.NextGlobalSolarEclipse(eclipse.peak)) {
  solarEclipseMinutes.push(Math.round(+eclipse.peak.date / minute));
}

console.log('// Sky events for 2020–2050. Regenerate with scripts/generate-lunar-events.cjs.');
for (const [name, values] of Object.entries({supermoonMinutes, micromoonMinutes, blueMoonMinutes, solarEclipseMinutes})) {
  console.log('const ' + name + '=[');
  for (let i = 0; i < values.length; i += 10) console.log('  ' + values.slice(i, i + 10).join(',') + ',');
  console.log('];');
}
console.log('// UTC peak, semi-durations in ms, Greenwich hour angle and change, declination at the contacts.');
console.log('// Shadow center at start/peak/end and its radii in lunar radii.');
console.log('const lunarEclipses=[');
for (const row of lunarEclipses) console.log('  [' + row.join(',') + '],');
console.log('];');
