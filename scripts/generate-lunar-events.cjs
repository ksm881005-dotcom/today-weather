// Regenerate the lunar event block in site/index.html with Astronomy Engine 2.1.19.
// Run: node scripts/generate-lunar-events.cjs /path/to/astronomy-engine/astronomy.js
const { resolve } = require('node:path');
const astronomy = require(resolve(process.argv[2]));
const first = new Date('2020-01-01T00:00:00Z');
const last = new Date('2051-01-01T00:00:00Z');
const minute = 60_000;
const day = 1440 * minute;

const supermoons = [];
for (let full = astronomy.SearchMoonPhase(180, first, 40); full.date < last;
     full = astronomy.SearchMoonPhase(180, new Date(+full.date + day), 40)) {
  const { x, y, z } = astronomy.GeoMoon(full);
  const distance = Math.hypot(x, y, z) * astronomy.KM_PER_AU;
  if (distance <= 360_000) supermoons.push(Math.round(+full.date / minute));
}

// Greenwich hour angle and declination of the Moon at each contact of totality.
function moonPosition(date) {
  const moon = astronomy.RotateVector(astronomy.Rotation_EQJ_EQD(date), astronomy.GeoMoon(date));
  const { ra, dec } = astronomy.EquatorFromVector(moon);
  const angle = (astronomy.SiderealTime(date) - ra) * 15;
  return [angle, dec].map(degrees => Number(degrees.toFixed(3)));
}

const eclipses = [];
for (let eclipse = astronomy.SearchLunarEclipse(first); eclipse.peak.date < last;
     eclipse = astronomy.NextLunarEclipse(eclipse.peak)) {
  if (eclipse.kind !== 'total') continue;
  const peak = +eclipse.peak.date;
  const start = Math.round(peak - eclipse.sd_total * minute);
  const end = Math.round(peak + eclipse.sd_total * minute);
  const [startAngle, startDec] = moonPosition(new Date(start));
  const [endAngle, endDec] = moonPosition(new Date(end));
  const angleChange = Number(((endAngle - startAngle + 360) % 360).toFixed(3));
  eclipses.push([start, end, startAngle, angleChange, startDec, endDec]);
}

console.log('// Lunar events for 2020–2050. Regenerate with scripts/generate-lunar-events.cjs.');
console.log('// Supermoons are listed in UTC epoch minutes.');
console.log('const supermoonMinutes=[');
for (let i = 0; i < supermoons.length; i += 10) console.log('  ' + supermoons.slice(i, i + 10).join(',') + ',');
console.log('];');
console.log('// Totality start/end (UTC ms), Greenwich hour angle and change, starting and ending declination.');
console.log('const totalLunarEclipses=[');
for (const row of eclipses) console.log('  [' + row.join(',') + '],');
console.log('];');
