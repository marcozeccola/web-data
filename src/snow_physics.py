"""Physical indices of the snow surface on a slope, from daily weather: the inputs that let the snow
model tell powder from crust, corn, wind-packed or wet snow.

Each route-day gets indices for the elevation of its top and for its aspect. They follow the
processes described in the snow-science literature, with thresholds taken from it where it gives one:

  sun on the slope   clear-sky beam on a 30 deg slope relative to flat ground, by aspect and day of
                     year (equivalent-latitude geometry, Buffo et al. 1972). At 46 N a north slope gets
                     no direct sun from December to February, a south slope 2-2.5 times flat ground.
  melt and refreeze  a melt day is a warm day or a sunny one on a sun-facing slope; a refreeze is a cold
                     or clear night. One or two cycles on new snow leave a breakable crust, three or
                     more make spring (corn) snow (Avalanche Canada; avalanche.org).
  new snow density   Hedstrom & Pomeroy (1998): rho = 67.92 + 51.25 exp(T / 2.59), light when cold,
                     heavy near 0 C.
  powder ageing      settlement speeds up about 10 % per degree C (snow viscosity in Crocus, Vionnet et
                     al. 2012), and sun on the slope ages it faster.
  wind transport     loose snow moves above about 18 km/h when fresh, 25 km/h after 2-3 days and
                     40 km/h when older; melted or rained-on snow does not move (Li & Pomeroy 1997;
                     Guyomarc'h & Merindol 1998). Windward slopes are scoured into crust and sastrugi,
                     lee slopes loaded.
  facets, hoar       cold clear nights with little wind keep the surface loose (near-surface facets)
                     or grow surface hoar, both pleasant to ski until wind or sun destroys them.
  rain               rain on snow wets it, and when it freezes leaves a crust on every aspect.

Thresholds marked as rules of thumb in the literature are kept as named constants. The gradient
boosting model downstream decides how much each index matters.

Daily data have no hour of day: a report describes the morning of its day, so the crust of day d is
the melt of day d-1 frozen by the night before d (whose minimum is in t_min of day d).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

LAT = np.deg2rad(45.8)    # middle of Piemonte and Valle d'Aosta
SLOPE = np.deg2rad(30)    # typical ski touring slope
# Sun classes: each aspect uses the beam ratio of its own direction (NE = NW etc. by symmetry);
# routes on several or all aspects ("Varie", "Tutte") count as flat ground.
SUN_CLASS = {"Nord": 0, "Nord-Est": 45, "Nord-Ovest": 45, "Est": 90, "Ovest": 90,
             "Sud-Est": 135, "Sud-Ovest": 135, "Sud": 180}
FLAT = -1

MELT_T = 1.0              # C: a day above this melts the surface on any aspect
SUN_MELT_T = -3.0         # C: above this, strong sun alone can melt a sun-facing slope
SUN_MELT_MJ = 8.0         # MJ/m2 of shortwave absorbed on the slope for a sun-only melt day
REFREEZE_T, CLEAR_REFREEZE_T = -3.0, -1.0   # C: night minimum that refreezes, under any / a clear sky
CLEAR = 0.6               # clearness index above which a day counts as sunny / a night as clear
RESET_SNOW = 5.0          # mm water (about 5 cm): new snow that buries the old surface
POWDER_SNOW = 8.0         # mm water: a snowfall that makes a new powder layer
# Wind: the literature gives thresholds for the mean wind at 10 m, but the reanalysis wind over the
# Alps is smoothed by its coarse terrain (median daily maximum 6.5 km/h at 2000 m in our zones), so
# the daily maximum gust stands in for the wind on the ridges, with the thresholds multiplied by a
# typical gust factor of 1.5.
GUST_FACTOR = 1.5
WIND_FRESH, WIND_2_3D, WIND_OLD = (GUST_FACTOR * v for v in (18.0, 25.0, 40.0))  # km/h, by age of the snow
HOAR_WIND, HOAR_KILL_WIND = GUST_FACTOR * 15.0, GUST_FACTOR * 25.0              # km/h: grow / destroy hoar

PROCESS_COLS = ["sun_ratio", "slope_sw", "clear", "new_snow_density", "melt_yday", "refreeze",
                "mf_cycles", "days_since_melt", "snow_since_melt", "powder_age", "loose_snow",
                "transport", "facet_nights", "surface_hoar", "days_since_rain", "wet_now"]


def _declination(doy: np.ndarray) -> np.ndarray:
    return np.deg2rad(23.45) * np.sin(np.deg2rad(360 * (284 + doy) / 365))


def extraterrestrial(doy: np.ndarray) -> np.ndarray:
    """Daily top-of-atmosphere shortwave on flat ground, MJ/m2 (FAO-56 formula)."""
    dec = _declination(doy)
    dr = 1 + 0.033 * np.cos(2 * np.pi * doy / 365)
    ws = np.arccos(np.clip(-np.tan(LAT) * np.tan(dec), -1, 1))
    return 24 * 60 / np.pi * 0.0820 * dr * (ws * np.sin(LAT) * np.sin(dec) + np.cos(LAT) * np.cos(dec) * np.sin(ws))


def beam_ratio(aspect_deg: float, doy: np.ndarray) -> np.ndarray:
    """Daily clear-sky direct beam on the slope / on flat ground (Duffie & Beckman incidence angle)."""
    if aspect_deg == FLAT:
        return np.ones(len(doy))
    w = np.deg2rad(np.linspace(-180, 180, 289))[None, :]   # hour angle, 5-minute steps
    dec = _declination(np.asarray(doy, dtype=float))[:, None]
    g = np.deg2rad(aspect_deg - 180)                         # azimuth from south, west positive
    cz = np.sin(dec) * np.sin(LAT) + np.cos(dec) * np.cos(LAT) * np.cos(w)
    ct = (np.sin(dec) * np.sin(LAT) * np.cos(SLOPE) - np.sin(dec) * np.cos(LAT) * np.sin(SLOPE) * np.cos(g)
          + np.cos(dec) * np.cos(LAT) * np.cos(SLOPE) * np.cos(w)
          + np.cos(dec) * np.sin(LAT) * np.sin(SLOPE) * np.cos(g) * np.cos(w)
          + np.cos(dec) * np.sin(SLOPE) * np.sin(g) * np.sin(w))
    up = cz > 0
    return np.where(up, np.clip(ct, 0, None), 0).sum(axis=1) / np.where(up, cz, 0).sum(axis=1)


def sun_class(exposure: pd.Series) -> pd.Series:
    """Aspect in degrees used for the sun geometry; FLAT for several, all or unknown aspects."""
    return exposure.map(SUN_CLASS).fillna(FLAT).astype(int)


def surface_processes(w: pd.DataFrame, aspect: int) -> pd.DataFrame:
    """Snow-surface indices for one zone, one elevation and one sun class, day by day.

    `w`: daily weather of one zone at the elevation wanted (t_max, t_min, t_mean, precip, gust_max,
    radiation, date, season), sorted by date. Returns the PROCESS_COLS, same index as `w`.
    """
    doy = w.date.dt.dayofyear.to_numpy()
    tx, tn, tm = w.t_max.to_numpy(), w.t_min.to_numpy(), w.t_mean.to_numpy()
    precip, wind, sw = w.precip.to_numpy(), w.gust_max.to_numpy(), w.radiation.to_numpy()
    season = w.season.to_numpy()
    snow = np.where(tm <= 1.0, precip, 0.0)   # same snow/rain split as weather_features
    rain = precip - snow

    ratio = beam_ratio(aspect, doy)
    clear = np.clip(sw / (0.78 * extraterrestrial(doy)), 0, 1.2)   # 0.78: clear-sky transmissivity at 2000 m
    direct = np.clip((clear - 0.3) / 0.5, 0, 1) * 0.8               # share of direct beam in the day's sunlight
    slope_sw = sw * (direct * ratio + 1 - direct)
    dtr = tx - tn
    clear_night = (clear > CLEAR) | (dtr > 8)

    n = len(w)
    out = {c: np.full(n, np.nan) for c in PROCESS_COLS}
    out["sun_ratio"], out["slope_sw"], out["clear"] = ratio, slope_sw, clear
    melt_prev = False
    mf = since_melt = snow_since_melt = age = loose = days_loose = hoar = since_rain = 0.0
    snow_age = 99
    for i in range(n):
        if i == 0 or season[i] != season[i - 1]:   # new winter: start from a blank state
            melt_prev, mf, since_melt, snow_since_melt, age, loose, hoar = False, 0, np.nan, 0.0, np.nan, 0.0, 0
            snow_age, since_rain = 99, np.nan
        fresh_snow = snow[i] >= 1
        snow_age = 0 if fresh_snow else snow_age + 1
        albedo = 0.85 if snow_age <= 2 else 0.65
        melt = tx[i] > MELT_T or (tx[i] > SUN_MELT_T and (1 - albedo) * slope_sw[i] > SUN_MELT_MJ)
        refreeze = tn[i] < REFREEZE_T or (tn[i] < CLEAR_REFREEZE_T and clear_night[i])

        # melt-freeze: yesterday's melt frozen by last night is this morning's crust
        if snow[i] >= RESET_SNOW:
            mf = 0
        elif melt_prev and refreeze:
            mf += 1
        if melt_prev:
            since_melt, snow_since_melt = 0, snow[i]
        else:
            since_melt, snow_since_melt = since_melt + 1, snow_since_melt + snow[i]

        # powder age: warm days and sun age it faster; a real snowfall restarts it
        if snow[i] >= POWDER_SNOW:
            age = 0.0
        elif not np.isnan(age):
            age += np.exp(0.1 * min(tm[i], 0)) * (1 + max(ratio[i] * clear[i] - 0.5, 0))

        # loose snow the wind can move: decays with time and warmth, gone after melt or rain
        k = 0.5 if tx[i] < -2 else 0.3
        loose = 0.0 if (melt_prev or rain[i] > 1) else loose * k + snow[i]
        days_loose = 0 if fresh_snow else days_loose + 1
        thr = WIND_FRESH if days_loose <= 1 else WIND_2_3D if days_loose <= 3 else WIND_OLD
        thr += 0.5 * max(tm[i] + 10, 0)   # warmer snow bonds faster and resists the wind
        transport = loose * max(wind[i] - thr, 0)

        # surface hoar: grows on clear, calm, cold nights; killed by wind, melt or new snow
        if fresh_snow or wind[i] > HOAR_KILL_WIND or melt_prev:
            hoar = 0
        elif clear_night[i] and wind[i] < HOAR_WIND and tn[i] < -3:
            hoar = 1

        if rain[i] > 1:
            since_rain = 0
        elif not np.isnan(since_rain):
            since_rain += 1

        out["melt_yday"][i], out["refreeze"][i], out["mf_cycles"][i] = melt_prev, refreeze, mf
        out["days_since_melt"][i], out["snow_since_melt"][i] = since_melt, snow_since_melt
        out["powder_age"][i], out["loose_snow"][i], out["transport"][i] = age, loose, transport
        out["surface_hoar"][i], out["days_since_rain"][i] = hoar, since_rain
        out["wet_now"][i] = (tn[i] > 0) or rain[i] > 1
        melt_prev = melt

    # cold clear nights without snow in the last 5 days: near-surface facets keep the snow loose
    fac = (clear_night & (tn < -5) & (snow < 1)).astype(float)
    out["facet_nights"] = pd.Series(fac).groupby(season).transform(lambda s: s.rolling(5, min_periods=1).sum()).to_numpy()
    # density of the snow fallen in the last 3 days (amount-weighted)
    rho = np.where(snow >= 1, 67.92 + 51.25 * np.exp(np.minimum(tm, 0) / 2.59), 0)
    num = pd.Series(rho * snow).groupby(season).transform(lambda s: s.rolling(3, min_periods=1).sum()).to_numpy()
    den = pd.Series(np.where(snow >= 1, snow, 0)).groupby(season).transform(lambda s: s.rolling(3, min_periods=1).sum()).to_numpy()
    out["new_snow_density"] = np.where(den > 0, num / np.where(den > 0, den, 1), np.nan)
    return pd.DataFrame(out, index=w.index)


def slope_processes(w: pd.DataFrame, keys: pd.DataFrame, ref_elevation: float, lapse: float) -> pd.DataFrame:
    """surface_processes for every (zone_id, band, sun) combination in `keys`.

    `w`: daily zone weather at `ref_elevation` (with a `season` column); temperatures are moved to
    each band with `lapse` C/m. Returns zone_id, date, band, sun and the PROCESS_COLS.
    """
    out = []
    by_zone = {z: g.sort_values("date") for z, g in w.groupby("zone_id")}
    for (zone, band), k in keys.drop_duplicates().groupby(["zone_id", "band"]):
        if zone not in by_zone:
            continue
        s = by_zone[zone].copy()
        for c in ("t_max", "t_min", "t_mean"):
            s[c] = s[c] + (ref_elevation - band) * lapse
        for aspect in k.sun.unique():
            p = surface_processes(s, int(aspect))
            out.append(p.assign(zone_id=zone, date=s.date.to_numpy(), band=band, sun=aspect))
    return pd.concat(out, ignore_index=True)


def exposure_to_wind(aspect_deg: pd.Series, wind_dir_sin: pd.Series, wind_dir_cos: pd.Series) -> pd.Series:
    """+1 when the slope faces the wind (scoured, wind crust), -1 when it is sheltered from it (loaded).
    0 for flat or multi-aspect routes. Wind direction is where the wind comes from."""
    a = np.deg2rad(aspect_deg.where(aspect_deg != FLAT))
    return (np.cos(a) * wind_dir_cos + np.sin(a) * wind_dir_sin).fillna(0)
