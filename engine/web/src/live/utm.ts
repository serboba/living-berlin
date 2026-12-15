// UTM zone 33 north (EPSG:25833, ETRS89 / GRS80), the grid Berlin's Geoportal keeps its maps in. Some of its WMS
// layers (the 1928 and 1938 air photographs) only draw in that grid, so their tiles are cut and laid out in it.
// Krüger series to the 6th order: well under a millimetre across the zone.
const a = 6378137, f = 1 / 298.257222101, n = f / (2 - f), k0 = 0.9996, E0 = 500000, L0 = (15 * Math.PI) / 180;
const A = (a / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
const al = [n / 2 - (2 * n ** 2) / 3 + (5 * n ** 3) / 16, (13 * n ** 2) / 48 - (3 * n ** 3) / 5, (61 * n ** 3) / 240];
const be = [n / 2 - (2 * n ** 2) / 3 + (37 * n ** 3) / 96, n ** 2 / 48 + n ** 3 / 15, (17 * n ** 3) / 480];
const de = [2 * n - (2 * n ** 2) / 3 - 2 * n ** 3, (7 * n ** 2) / 3 - (8 * n ** 3) / 5, (56 * n ** 3) / 15];
const e2 = (2 * Math.sqrt(n)) / (1 + n);

/** lon/lat (degrees) → [easting, northing] in metres */
export function toUtm33(lon: number, lat: number): [number, number] {
  const p = (lat * Math.PI) / 180, l = (lon * Math.PI) / 180 - L0, s = Math.sin(p);
  const t = Math.sinh(Math.atanh(s) - e2 * Math.atanh(e2 * s)), xi = Math.atan2(t, Math.cos(l)), eta = Math.atanh(Math.sin(l) / Math.sqrt(1 + t * t));
  let x = xi, y = eta;
  for (let j = 1; j <= 3; j++) { x += al[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta); y += al[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta); }
  return [E0 + k0 * A * y, k0 * A * x];
}
/** [easting, northing] → lon/lat (degrees) */
export function fromUtm33(e: number, nn: number): [number, number] {
  const xi = nn / (k0 * A), eta = (e - E0) / (k0 * A);
  let x = xi, y = eta;
  for (let j = 1; j <= 3; j++) { x -= be[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta); y -= be[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta); }
  const chi = Math.asin(Math.sin(x) / Math.cosh(y));
  let p = chi; for (let j = 1; j <= 3; j++) p += de[j - 1] * Math.sin(2 * j * chi);
  return [((L0 + Math.atan2(Math.sinh(y), Math.cos(x))) * 180) / Math.PI, (p * 180) / Math.PI];
}
