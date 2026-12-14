"""ETRS89 / UTM zone 33N (EPSG:25833) -> WGS84 lon/lat, Krueger series (exact to well under a millimetre in Berlin).
Berlin's official data (LoD2, Baumbestand) is in this CRS; no pyproj needed."""
import numpy as np
_A, _F, _K0, _LON0, _FE = 6378137.0, 1 / 298.257222101, 0.9996, 15.0, 500000.0
_n = _F / (2 - _F)
_AA = _A / (1 + _n) * (1 + _n ** 2 / 4 + _n ** 4 / 64)
_BETA = [_n / 2 - 2 / 3 * _n ** 2 + 37 / 96 * _n ** 3, 1 / 48 * _n ** 2 + 1 / 15 * _n ** 3, 17 / 480 * _n ** 3]
_DELTA = [2 * _n - 2 / 3 * _n ** 2 - 2 * _n ** 3, 7 / 3 * _n ** 2 - 8 / 5 * _n ** 3, 56 / 15 * _n ** 3]


def utm33_to_lonlat(E, N):
    E = np.asarray(E, 'f8'); N = np.asarray(N, 'f8')
    xi = N / (_K0 * _AA); eta = (E - _FE) / (_K0 * _AA); xp, ep = xi.copy(), eta.copy()
    for j in range(1, 4):
        xp -= _BETA[j - 1] * np.sin(2 * j * xi) * np.cosh(2 * j * eta)
        ep -= _BETA[j - 1] * np.cos(2 * j * xi) * np.sinh(2 * j * eta)
    chi = np.arcsin(np.sin(xp) / np.cosh(ep)); phi = chi.copy()
    for j in range(1, 4): phi += _DELTA[j - 1] * np.sin(2 * j * chi)
    lam = np.arctan2(np.sinh(ep), np.cos(xp))
    return _LON0 + np.degrees(lam), np.degrees(phi)
