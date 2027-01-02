(function () {
  "use strict";

  var UNLOCK_KEY = "bcf-conditions-unlocked";
  var SPOT_KEY = "bcf-conditions-spot";
  var FAV_KEY = "bcf-conditions-favs";
  var CACHE_KEY = "bcf-conditions-http";
  var TIDE_MILES = 50;
  var SUBSCRIBE = "https://bcf-knot-signup.bigcs.workers.dev/subscribe";
  var NWS_HEADERS = { Accept: "application/geo+json" };

  var state = {
    unlocked: localStorage.getItem(UNLOCK_KEY) === "1",
    spot: readJson(SPOT_KEY, null),
    favs: readJson(FAV_KEY, []),
    data: null,
    deferredInstall: null,
    timeZone: ""
  };

  var els = {
    locate: document.getElementById("locate-btn"),
    form: document.getElementById("spot-form"),
    query: document.getElementById("spot-query"),
    status: document.getElementById("spot-status"),
    favRow: document.getElementById("fav-row"),
    saveFav: document.getElementById("save-fav"),
    preview: document.getElementById("preview-card"),
    previewStats: document.getElementById("preview-stats"),
    previewAlerts: document.getElementById("preview-alerts"),
    previewNote: document.getElementById("preview-note"),
    gate: document.getElementById("gate-card"),
    gateForm: document.getElementById("gate-form"),
    gateEmail: document.getElementById("gate-email"),
    gateWebsite: document.getElementById("gate-website"),
    gateMsg: document.getElementById("gate-msg"),
    gateSubmit: document.getElementById("gate-submit"),
    full: document.getElementById("full-app"),
    installCard: document.getElementById("install-card"),
    installCopy: document.getElementById("install-copy"),
    installBtn: document.getElementById("install-btn"),
    ratingDays: document.getElementById("rating-days"),
    tides: document.getElementById("tides-body"),
    weather: document.getElementById("weather-body"),
    astro: document.getElementById("astro-body")
  };

  function readJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function ymd(date) {
    return date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate());
  }

  function addDays(date, n) {
    var d = new Date(date.getTime());
    d.setDate(d.getDate() + n);
    return d;
  }

  function fmtTime(date) {
    if (!date || isNaN(date.getTime())) return "—";
    var opts = { hour: "numeric", minute: "2-digit" };
    if (state.timeZone) opts.timeZone = state.timeZone;
    return date.toLocaleTimeString([], opts);
  }

  function fmtDay(date) {
    var opts = { weekday: "short", month: "short", day: "numeric" };
    if (state.timeZone) opts.timeZone = state.timeZone;
    return date.toLocaleDateString([], opts);
  }

  function zonedYmd(date, timeZone) {
    var parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone || undefined,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(date);
    var map = {};
    parts.forEach(function (p) {
      map[p.type] = p.value;
    });
    return map.year + "-" + map.month + "-" + map.day;
  }

  function dateFromYmd(ymdText) {
    var bits = ymdText.split("-").map(Number);
    return new Date(Date.UTC(bits[0], bits[1] - 1, bits[2], 16, 0, 0));
  }

  function startOfZonedDay(ymdText, timeZone) {
    if (!timeZone) return new Date(ymdText + "T00:00:00");
    var noonUtc = new Date(ymdText + "T12:00:00Z");
    var local = new Date(noonUtc.toLocaleString("en-US", { timeZone: timeZone }));
    var utc = new Date(noonUtc.toLocaleString("en-US", { timeZone: "UTC" }));
    var offset = utc.getTime() - local.getTime();
    return new Date(new Date(ymdText + "T00:00:00Z").getTime() + offset);
  }

  function addYmd(ymdText, days) {
    var d = dateFromYmd(ymdText);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  function tideClock(stamp) {
    var m = String(stamp || "").match(/(\d{2}):(\d{2})$/);
    if (!m) return stamp;
    var h = Number(m[1]);
    var ampm = h >= 12 ? "PM" : "AM";
    var hr = h % 12 || 12;
    return hr + ":" + m[2] + " " + ampm;
  }

  function milesBetween(aLat, aLon, bLat, bLon) {
    var r = 3958.8;
    var dLat = rad(bLat - aLat);
    var dLon = rad(bLon - aLon);
    var s =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * r * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function rad(d) {
    return (d * Math.PI) / 180;
  }

  function cacheGet(url, maxAgeMs) {
    var bag = readJson(CACHE_KEY, {});
    var hit = bag[url];
    if (!hit) return null;
    if (Date.now() - hit.t > maxAgeMs) return null;
    return hit.v;
  }

  function cacheSet(url, value) {
    var bag = readJson(CACHE_KEY, {});
    bag[url] = { t: Date.now(), v: value };
    var keys = Object.keys(bag);
    if (keys.length > 40) {
      keys
        .sort(function (a, b) {
          return bag[a].t - bag[b].t;
        })
        .slice(0, keys.length - 40)
        .forEach(function (k) {
          delete bag[k];
        });
    }
    try {
      writeJson(CACHE_KEY, bag);
    } catch (err) {
      localStorage.removeItem(CACHE_KEY);
    }
  }

  function fetchJson(url, opts, maxAgeMs) {
    var cached = cacheGet(url, maxAgeMs || 30 * 60 * 1000);
    if (cached) return Promise.resolve(cached);
    var fromCacheApi = Promise.resolve(null);
    if (window.caches) {
      fromCacheApi = caches.open("bcf-conditions-api").then(function (cache) {
        return cache.match(url).then(function (res) {
          if (!res) return null;
          var stamp = Number(res.headers.get("x-bcf-cached-at") || 0);
          if (stamp && Date.now() - stamp > (maxAgeMs || 30 * 60 * 1000)) return null;
          return res.json();
        });
      }).catch(function () {
        return null;
      });
    }
    return fromCacheApi.then(function (hit) {
      if (hit) return hit;
      return fetch(url, opts || {}).then(function (res) {
        if (!res.ok) throw new Error("Request failed");
        return res.json().then(function (data) {
          var raw = JSON.stringify(data);
          if (raw.length < 180000) cacheSet(url, data);
          if (window.caches) {
            caches.open("bcf-conditions-api").then(function (cache) {
              cache.put(
                url,
                new Response(raw, {
                  headers: {
                    "Content-Type": "application/json",
                    "x-bcf-cached-at": String(Date.now())
                  }
                })
              );
            }).catch(function () {});
          }
          return data;
        });
      });
    });
  }

  function parseLatLon(text) {
    var m = String(text || "")
      .trim()
      .match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
    if (!m) return null;
    var lat = Number(m[1]);
    var lon = Number(m[2]);
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return { lat: lat, lon: lon, name: lat.toFixed(3) + ", " + lon.toFixed(3) };
  }

  function stateHint(query) {
    var m = String(query || "")
      .toUpperCase()
      .match(/\b([A-Z]{2})\b/);
    return m ? m[1] : "";
  }

  var STATE_NAMES = {
    AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
    CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia",
    HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
    KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
    MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri",
    MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
    NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio",
    OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina",
    SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
    VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming"
  };

  function geocode(query) {
    var parsed = parseLatLon(query);
    if (parsed) return Promise.resolve(parsed);
    var hint = stateHint(query);
    var name = query.replace(/,?\s*[A-Za-z]{2}\s*$/, "").trim() || query;
    var url =
      "https://geocoding-api.open-meteo.com/v1/search?name=" +
      encodeURIComponent(name) +
      "&count=8&language=en&format=json";
    return fetchJson(url, {}, 24 * 60 * 60 * 1000).then(function (data) {
      var results = data.results || [];
      if (!results.length) throw new Error("No place found. Try a town name or lat, lon.");
      if (hint && STATE_NAMES[hint]) {
        var matched = results.filter(function (r) {
          return r.admin1 === STATE_NAMES[hint] || r.country_code === hint;
        });
        if (matched.length) results = matched;
      }
      var top = results[0];
      var label = top.name + (top.admin1 ? ", " + top.admin1 : "");
      return { lat: top.latitude, lon: top.longitude, name: label };
    });
  }

  function nearestStation(lat, lon, stations) {
    var best = null;
    stations.forEach(function (st) {
      var d = milesBetween(lat, lon, Number(st.lat), Number(st.lng));
      if (!best || d < best.miles) best = { station: st, miles: d };
    });
    return best;
  }

  function moonName(phase) {
    if (phase < 0.03 || phase > 0.97) return "New moon";
    if (phase < 0.22) return "Waxing crescent";
    if (phase < 0.28) return "First quarter";
    if (phase < 0.47) return "Waxing gibbous";
    if (phase < 0.53) return "Full moon";
    if (phase < 0.72) return "Waning gibbous";
    if (phase < 0.78) return "Last quarter";
    return "Waning crescent";
  }

  function moonTransit(date, lat, lon) {
    var best = null;
    var start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0);
    for (var i = 0; i <= 24 * 6; i++) {
      var t = new Date(start.getTime() + i * 10 * 60 * 1000);
      var alt = SunCalc.getMoonPosition(t, lat, lon).altitude;
      if (!best || alt > best.alt) best = { time: t, alt: alt };
    }
    var under = new Date(best.time.getTime() + 12.4 * 60 * 60 * 1000);
    if (under.getDate() !== start.getDate()) {
      under = new Date(best.time.getTime() - 12.4 * 60 * 60 * 1000);
    }
    return { overhead: best.time, underfoot: under };
  }

  function inWindow(time, center, hours) {
    if (!center || isNaN(center.getTime())) return false;
    return Math.abs(time.getTime() - center.getTime()) <= hours * 60 * 60 * 1000;
  }

  function windMph(text) {
    var nums = String(text || "").match(/\d+/g);
    if (!nums) return 0;
    return Math.max.apply(null, nums.map(Number));
  }

  function ratingLabel(score) {
    if (score >= 78) return "Great";
    if (score >= 64) return "Good";
    if (score >= 48) return "Fair";
    return "Poor";
  }

  function scoreDay(day, astro, tides, weather) {
    var score = 38;
    var windows = [];
    var majors = [
      { name: "Major · moon overhead", time: astro.overhead },
      { name: "Major · moon underfoot", time: astro.underfoot }
    ];
    var minors = [
      { name: "Minor · moonrise", time: astro.moonrise },
      { name: "Minor · moonset", time: astro.moonset }
    ];
    var majorNearLight = false;
    var minorNearLight = false;
    majors.forEach(function (w) {
      if (!w.time) return;
      windows.push(w.name + " · " + fmtTime(new Date(w.time.getTime() - 60 * 60 * 1000)) + "–" + fmtTime(new Date(w.time.getTime() + 60 * 60 * 1000)));
      if (inWindow(w.time, astro.dawn, 2) || inWindow(w.time, astro.dusk, 2) || inWindow(w.time, astro.sunrise, 2) || inWindow(w.time, astro.sunset, 2)) {
        majorNearLight = true;
      }
    });
    minors.forEach(function (w) {
      if (!w.time) return;
      windows.push(w.name + " · " + fmtTime(new Date(w.time.getTime() - 45 * 60 * 1000)) + "–" + fmtTime(new Date(w.time.getTime() + 45 * 60 * 1000)));
      if (inWindow(w.time, astro.dawn, 1.5) || inWindow(w.time, astro.dusk, 1.5) || inWindow(w.time, astro.sunrise, 1.5) || inWindow(w.time, astro.sunset, 1.5)) {
        minorNearLight = true;
      }
    });
    if (astro.dawn) windows.push("Dawn · " + fmtTime(astro.dawn) + "–" + fmtTime(astro.sunrise));
    if (astro.dusk) windows.push("Dusk · " + fmtTime(astro.sunset) + "–" + fmtTime(astro.dusk));
    score += majorNearLight ? 16 : 7;
    score += minorNearLight ? 8 : 3;
    if (astro.dawn) score += 4;
    if (astro.dusk) score += 4;
    var tideBoost = false;
    (tides || []).forEach(function (tide) {
      var t = tide.time;
      if (inWindow(t, astro.dawn, 1.5) || inWindow(t, astro.dusk, 1.5) || inWindow(t, astro.overhead, 1.5) || inWindow(t, astro.sunrise, 1.5) || inWindow(t, astro.sunset, 1.5)) {
        tideBoost = true;
      }
    });
    if (tideBoost) score += 8;
    var wind = weather && weather.windMph ? weather.windMph : 0;
    if (wind >= 25) score -= 18;
    else if (wind >= 18) score -= 10;
    else if (wind >= 12) score -= 4;
    if (weather && weather.pressureTrend === "falling") score += 4;
    if (astro.phase < 0.06 || astro.phase > 0.94 || (astro.phase > 0.44 && astro.phase < 0.56)) score += 8;
    else if ((astro.phase > 0.22 && astro.phase < 0.28) || (astro.phase > 0.72 && astro.phase < 0.78)) score += 3;
    score = Math.max(20, Math.min(96, score));
    return { score: score, label: ratingLabel(score), windows: windows.slice(0, 5) };
  }

  function dayAstro(date, lat, lon) {
    var sun = SunCalc.getTimes(date, lat, lon);
    var moon = SunCalc.getMoonTimes(date, lat, lon);
    var illum = SunCalc.getMoonIllumination(date);
    var transit = moonTransit(date, lat, lon);
    return {
      sunrise: sun.sunrise,
      sunset: sun.sunset,
      dawn: sun.dawn,
      dusk: sun.dusk,
      moonrise: moon.rise || null,
      moonset: moon.set || null,
      moonAlways: moon.alwaysUp ? "up" : moon.alwaysDown ? "down" : "",
      phase: illum.phase,
      fraction: illum.fraction,
      overhead: transit.overhead,
      underfoot: transit.underfoot
    };
  }

  function loadTides(spot) {
    var stationsUrl =
      "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=tidepredictions";
    return fetchJson(stationsUrl, {}, 7 * 24 * 60 * 60 * 1000).then(function (payload) {
      var near = nearestStation(spot.lat, spot.lon, payload.stations || []);
      if (!near || near.miles > TIDE_MILES) {
        return { applies: false, miles: near ? near.miles : null, station: near ? near.station : null };
      }
      var begin = ymd(new Date());
      var end = ymd(addDays(new Date(), 2));
      var hiloUrl =
        "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?begin_date=" +
        begin +
        "&end_date=" +
        end +
        "&station=" +
        near.station.id +
        "&product=predictions&datum=MLLW&interval=hilo&units=english&time_zone=lst_ldt&format=json&application=BigCsFishingConditions";
      var curveUrl =
        "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?begin_date=" +
        begin +
        "&end_date=" +
        begin +
        "&station=" +
        near.station.id +
        "&product=predictions&datum=MLLW&interval=h&units=english&time_zone=lst_ldt&format=json&application=BigCsFishingConditions";
      return Promise.all([
        fetchJson(hiloUrl, {}, 60 * 60 * 1000),
        fetchJson(curveUrl, {}, 60 * 60 * 1000).catch(function () {
          return { predictions: [] };
        })
      ]).then(function (pair) {
        var hilo = (pair[0].predictions || []).map(function (p) {
          return {
            stamp: p.t,
            time: new Date(p.t.replace(" ", "T")),
            value: Number(p.v),
            type: p.type
          };
        });
        return {
          applies: true,
          station: near.station,
          miles: near.miles,
          hilo: hilo,
          curve: pair[1].predictions || []
        };
      });
    });
  }

  function loadWeather(spot) {
    var pointUrl =
      "https://api.weather.gov/points/" + spot.lat.toFixed(4) + "," + spot.lon.toFixed(4);
    return fetchJson(pointUrl, { headers: NWS_HEADERS }, 6 * 60 * 60 * 1000).then(function (point) {
      var props = point.properties || {};
      var jobs = [
        fetchJson(props.forecast, { headers: NWS_HEADERS }, 30 * 60 * 1000),
        fetchJson(props.forecastHourly, { headers: NWS_HEADERS }, 30 * 60 * 1000),
        fetchJson(
          "https://api.weather.gov/alerts/active?point=" + spot.lat.toFixed(4) + "," + spot.lon.toFixed(4),
          { headers: NWS_HEADERS },
          10 * 60 * 1000
        ).catch(function () {
          return { features: [] };
        })
      ];
      if (state.unlocked && props.forecastGridData) {
        jobs.push(
          fetchJson(props.forecastGridData, { headers: NWS_HEADERS }, 60 * 60 * 1000).catch(function () {
            return null;
          })
        );
      } else {
        jobs.push(Promise.resolve(null));
      }
      jobs.push(
        fetchJson(
          "https://api.weather.gov/zones?type=coastal&point=" + spot.lat.toFixed(4) + "," + spot.lon.toFixed(4),
          { headers: NWS_HEADERS },
          6 * 60 * 60 * 1000
        ).catch(function () {
          return { features: [] };
        })
      );
      return Promise.all(jobs).then(function (parts) {
        return {
          point: props,
          forecast: parts[0],
          hourly: parts[1],
          alerts: parts[2],
          grid: parts[3],
          coastal: parts[4]
        };
      });
    });
  }

  function pressureTrend(grid) {
    if (!grid || !grid.properties || !grid.properties.pressure) return "";
    var values = grid.properties.pressure.values || [];
    if (values.length < 4) return "";
    var first = values[0].value;
    var later = values[Math.min(6, values.length - 1)].value;
    if (first > 200) {
      first = first / 3386.39;
      later = later / 3386.39;
    }
    var delta = later - first;
    if (delta <= -0.04) return "falling";
    if (delta >= 0.04) return "rising";
    return "steady";
  }

  function marineLink(spot) {
    return (
      "https://marine.weather.gov/MapClick.php?lat=" +
      spot.lat.toFixed(3) +
      "&lon=" +
      spot.lon.toFixed(3)
    );
  }

  function findCoastalZone(spot) {
    var offsets = [
      [0, 0],
      [0, -0.15],
      [0, 0.15],
      [-0.12, 0],
      [0.12, 0],
      [-0.1, -0.2],
      [-0.1, 0.2]
    ];
    var i = 0;
    function next() {
      if (i >= offsets.length) return Promise.resolve(null);
      var lat = spot.lat + offsets[i][0];
      var lon = spot.lon + offsets[i][1];
      i += 1;
      return fetchJson(
        "https://api.weather.gov/zones?type=coastal&point=" + lat.toFixed(4) + "," + lon.toFixed(4),
        { headers: NWS_HEADERS },
        6 * 60 * 60 * 1000
      )
        .then(function (data) {
          var hit = ((data && data.features) || [])[0];
          return hit || next();
        })
        .catch(function () {
          return next();
        });
    }
    return next();
  }

  function loadMarine(spot, weather, tides) {
    var nearCoast = tides && tides.applies;
    var coastalGuess = ((weather.coastal && weather.coastal.features) || [])[0];
    if (!coastalGuess && !nearCoast) return Promise.resolve(null);
    var office = weather.point && weather.point.gridId;
    var link = marineLink(spot);
    return findCoastalZone(spot).then(function (coastal) {
      coastal = coastal || coastalGuess;
      var zoneId = coastal ? coastal.properties.id : "";
      var zoneName = coastal ? coastal.properties.name : "";
      return loadMarineProduct(office, zoneId, zoneName, link);
    });
  }

  function loadMarineProduct(office, zoneId, zoneName, link) {
    if (!office) {
      return Promise.resolve({ zoneId: zoneId, zoneName: zoneName, text: "", link: link });
    }
    var listUrl = "https://api.weather.gov/products/types/CWF/locations/" + office;
    return fetchJson(listUrl, { headers: { Accept: "application/ld+json" } }, 30 * 60 * 1000)
      .then(function (list) {
        var latest = (list["@graph"] || [])[0];
        if (!latest) throw new Error("no marine product");
        return fetchJson(
          "https://api.weather.gov/products/" + latest.id,
          { headers: { Accept: "application/ld+json" } },
          30 * 60 * 1000
        );
      })
      .then(function (product) {
        var text = product.productText || "";
        var excerpt = text;
        if (zoneId && text.indexOf(zoneId) !== -1) {
          var start = text.indexOf(zoneId);
          excerpt = text.slice(start, start + 900);
        } else {
          excerpt = text.replace(/^[\s\S]*?Coastal Waters Forecast/, "Coastal Waters Forecast").slice(0, 900);
        }
        return { zoneId: zoneId, zoneName: zoneName, text: excerpt, link: link };
      })
      .catch(function () {
        return { zoneId: zoneId, zoneName: zoneName, text: "", link: link };
      });
  }

  function setStatus(text) {
    els.status.textContent = text;
  }

  function renderFavs() {
    els.favRow.innerHTML = "";
    if (!state.favs.length) {
      els.favRow.hidden = true;
      return;
    }
    els.favRow.hidden = false;
    state.favs.forEach(function (fav, idx) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.textContent = fav.name;
      btn.addEventListener("click", function () {
        setSpot(fav);
      });
      els.favRow.appendChild(btn);
    });
  }

  function renderPreview(bundle) {
    els.preview.hidden = false;
    var hourly = (((bundle.weather.hourly || {}).properties || {}).periods || [])[0] || {};
    var forecast = (((bundle.weather.forecast || {}).properties || {}).periods || [])[0] || {};
    els.previewStats.innerHTML =
      stat(hourly.temperature != null ? hourly.temperature + "°" + (hourly.temperatureUnit || "F") : "—", "Temp now") +
      stat((hourly.windSpeed || forecast.windSpeed || "—") + " " + (hourly.windDirection || forecast.windDirection || ""), "Wind") +
      stat(forecast.shortForecast || hourly.shortForecast || "—", "Sky") +
      stat(fmtTime(bundle.astroToday.sunrise), "Sunrise");
    var alerts = ((bundle.weather.alerts || {}).features || []).slice(0, 3);
    els.previewAlerts.innerHTML = alerts
      .map(function (f) {
        return '<p class="alert">' + escapeHtml(f.properties.event || "Weather alert") + "</p>";
      })
      .join("");
    els.previewNote.textContent = state.unlocked
      ? "Full tides, 3-day ratings, moon, and marine notes are below."
      : "This is the free preview. Unlock for tides, the next two days, moon times, and best-time windows.";
  }

  function stat(value, label) {
    return '<div class="stat"><b>' + escapeHtml(String(value)) + "</b><span>" + escapeHtml(label) + "</span></div>";
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderFull(bundle) {
    renderRatings(bundle);
    renderTides(bundle);
    renderWeather(bundle);
    renderAstro(bundle);
    maybeShowInstall();
  }

  function renderRatings(bundle) {
    els.ratingDays.innerHTML = bundle.days
      .map(function (day) {
        return (
          '<article class="day"><strong>' +
          escapeHtml(fmtDay(day.date)) +
          '</strong> <span class="rating ' +
          day.rating.label.toLowerCase() +
          '">' +
          day.rating.label +
          "</span><ul class=\"windows\">" +
          day.rating.windows.map(function (w) {
            return "<li>" + escapeHtml(w) + "</li>";
          }).join("") +
          "</ul></article>"
        );
      })
      .join("");
  }

  function renderTides(bundle) {
    var tides = bundle.tides;
    if (!tides || tides.error) {
      els.tides.innerHTML = '<p class="err">Tide data did not load. Try again in a bit.</p>';
      return;
    }
    if (!tides.applies) {
      els.tides.innerHTML =
        "<p>Tides don't apply here. The nearest NOAA tide station is " +
        (tides.miles != null ? Math.round(tides.miles) + " miles away" : "too far inland") +
        ".</p>";
      return;
    }
    var byDay = {};
    tides.hilo.forEach(function (p) {
      var key = String(p.stamp || "").slice(0, 10);
      (byDay[key] || (byDay[key] = [])).push(p);
    });
    var html =
      "<p><strong>" +
      escapeHtml(tides.station.name) +
      "</strong> · " +
      tides.miles.toFixed(1) +
      " miles away · station " +
      escapeHtml(tides.station.id) +
      "</p>";
    html += curveSvg(tides.curve);
    Object.keys(byDay).forEach(function (key) {
      html += "<h3 class=\"muted\">" + escapeHtml(fmtDay(dateFromYmd(key))) + "</h3><ul class=\"tide-list\">";
      byDay[key].forEach(function (p) {
        html +=
          "<li><span>" +
          (p.type === "H" ? "High" : "Low") +
          "</span><span>" +
          tideClock(p.stamp) +
          " · " +
          p.value.toFixed(2) +
          " ft</span></li>";
      });
      html += "</ul>";
    });
    els.tides.innerHTML = html;
  }

  function curveSvg(points) {
    if (!points || points.length < 2) return "";
    var vals = points.map(function (p) {
      return Number(p.v);
    });
    var min = Math.min.apply(null, vals);
    var max = Math.max.apply(null, vals);
    var span = max - min || 1;
    var d = points
      .map(function (p, i) {
        var x = (i / (points.length - 1)) * 300;
        var y = 80 - ((Number(p.v) - min) / span) * 70;
        return (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
      })
      .join(" ");
    return (
      '<svg class="curve" viewBox="0 0 300 90" role="img" aria-label="Tide curve for today"><path d="' +
      d +
      '" fill="none" stroke="#ffc400" stroke-width="3"/></svg>'
    );
  }

  function renderWeather(bundle) {
    var weather = bundle.weather;
    if (!weather || weather.error) {
      els.weather.innerHTML = '<p class="err">Weather did not load. NWS may be down, or this spot may be outside U.S. coverage.</p>';
      return;
    }
    var periods = ((weather.forecast || {}).properties || {}).periods || [];
    var hourly = ((weather.hourly || {}).properties || {}).periods || [];
    var now = hourly[0] || {};
    var html =
      '<div class="stats">' +
      stat(now.temperature != null ? now.temperature + "°" + (now.temperatureUnit || "F") : "—", "Now") +
      stat((now.windSpeed || "—") + " " + (now.windDirection || ""), "Wind") +
      stat(now.shortForecast || "—", "Sky") +
      stat(bundle.pressureTrend || "n/a", "Pressure") +
      "</div>";
    var alerts = ((weather.alerts || {}).features || []);
    if (alerts.length) {
      html += alerts
        .slice(0, 4)
        .map(function (f) {
          return (
            '<p class="alert"><strong>' +
            escapeHtml(f.properties.event || "Alert") +
            "</strong> " +
            escapeHtml(f.properties.headline || "") +
            "</p>"
          );
        })
        .join("");
    } else {
      html += '<p class="okbox">No active NWS alerts for this spot.</p>';
    }
    html += periods
      .slice(0, 6)
      .map(function (p) {
        return (
          "<p><strong>" +
          escapeHtml(p.name) +
          "</strong> · " +
          p.temperature +
          "° · " +
          escapeHtml(p.windSpeed + " " + p.windDirection) +
          "<br><span class=\"muted\">" +
          escapeHtml(p.shortForecast) +
          "</span></p>"
        );
      })
      .join("");
    if (bundle.marine) {
      html += "<h3>Marine forecast</h3>";
      if (bundle.marine.zoneName) {
        html += "<p class=\"muted\">" + escapeHtml(bundle.marine.zoneName) + (bundle.marine.zoneId ? " · " + escapeHtml(bundle.marine.zoneId) : "") + "</p>";
      }
      if (bundle.marine.text) {
        html += '<pre class="marine">' + escapeHtml(bundle.marine.text) + "</pre>";
      } else {
        html += "<p class=\"muted\">Zone text was not available from the NWS API for this spot.</p>";
      }
      html +=
        '<p><a href="' +
        bundle.marine.link +
        '" target="_blank" rel="noopener">Open the NWS marine forecast</a></p>';
    }
    els.weather.innerHTML = html;
  }

  function renderAstro(bundle) {
    els.astro.innerHTML = bundle.days
      .map(function (day) {
        var a = day.astro;
        return (
          '<article class="day"><strong>' +
          escapeHtml(fmtDay(day.date)) +
          "</strong><p>Sunrise " +
          fmtTime(a.sunrise) +
          " · Sunset " +
          fmtTime(a.sunset) +
          "<br>Moon " +
          escapeHtml(moonName(a.phase)) +
          " · " +
          Math.round(a.fraction * 100) +
          "% lit<br>Moonrise " +
          (a.moonrise ? fmtTime(a.moonrise) : a.moonAlways === "up" ? "up all day" : "—") +
          " · Moonset " +
          (a.moonset ? fmtTime(a.moonset) : a.moonAlways === "down" ? "down all day" : "—") +
          "</p></article>"
        );
      })
      .join("");
  }

  function showGate() {
    els.gate.hidden = state.unlocked;
    els.full.hidden = !state.unlocked;
    els.saveFav.hidden = !state.unlocked || !state.spot;
  }

  function maybeShowInstall() {
    if (!state.unlocked) return;
    var standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;
    if (standalone) {
      els.installCard.hidden = true;
      return;
    }
    els.installCard.hidden = false;
    var ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    if (state.deferredInstall) {
      els.installBtn.hidden = false;
      els.installCopy.textContent = "Install this app on your home screen for quicker checks at the ramp.";
    } else if (ios) {
      els.installBtn.hidden = true;
      els.installCopy.textContent = "On iPhone, tap Share, then Add to Home Screen.";
    } else {
      els.installBtn.hidden = true;
      els.installCopy.textContent = "Use your browser menu to install or add this app to the home screen.";
    }
  }

  function setSpot(spot) {
    state.spot = spot;
    writeJson(SPOT_KEY, spot);
    setStatus("Loading " + spot.name + "…");
    els.saveFav.hidden = !state.unlocked;
    loadSpot(spot);
  }

  function loadSpot(spot) {
    Promise.all([
      loadWeather(spot).catch(function (err) {
        return { error: true, message: String(err) };
      }),
      state.unlocked
        ? loadTides(spot).catch(function () {
            return { error: true };
          })
        : Promise.resolve(null)
    ]).then(function (pair) {
      var weather = pair[0];
      var tides = pair[1];
      state.timeZone = weather && weather.point && weather.point.timeZone ? weather.point.timeZone : "";
      var today = zonedYmd(new Date(), state.timeZone);
      var days = [0, 1, 2].map(function (n) {
        var ymdText = addYmd(today, n);
        var date = startOfZonedDay(ymdText, state.timeZone);
        return { date: date, ymd: ymdText, astro: dayAstro(date, spot.lat, spot.lon) };
      });
      var trend = weather && !weather.error ? pressureTrend(weather.grid) : "";
      days.forEach(function (day, idx) {
        var period = weather && !weather.error ? (((weather.forecast || {}).properties || {}).periods || [])[idx * 2] : null;
        var dayTides =
          tides && tides.hilo
            ? tides.hilo.filter(function (t) {
                return String(t.stamp || "").slice(0, 10) === day.ymd;
              })
            : [];
        day.rating = scoreDay(day.date, day.astro, dayTides, {
          windMph: windMph(period && period.windSpeed),
          pressureTrend: idx === 0 ? trend : ""
        });
      });
      var bundle = {
        weather: weather,
        tides: tides,
        days: days,
        astroToday: days[0].astro,
        pressureTrend: trend,
        marine: null
      };
      state.data = bundle;
      setStatus(spot.name + " · " + spot.lat.toFixed(3) + ", " + spot.lon.toFixed(3));
      if (weather && weather.error) {
        els.preview.hidden = false;
        els.previewStats.innerHTML = "";
        els.previewAlerts.innerHTML = '<p class="err">Could not load weather for this spot.</p>';
      } else {
        renderPreview(bundle);
      }
      showGate();
      if (!state.unlocked) return;
      return loadMarine(spot, weather.error ? { coastal: { features: [] }, point: {} } : weather, tides).then(function (marine) {
        bundle.marine = marine;
        renderFull(bundle);
      });
    });
  }

  els.locate.addEventListener("click", function () {
    if (!navigator.geolocation) {
      setStatus("This browser cannot share location. Search a place instead.");
      return;
    }
    setStatus("Asking for location…");
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        setSpot({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          name: "Current location"
        });
      },
      function () {
        setStatus("Location permission was declined. Search a place or enter lat, lon.");
      },
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 60000 }
    );
  });

  els.form.addEventListener("submit", function (event) {
    event.preventDefault();
    var q = els.query.value.trim();
    if (!q) return;
    setStatus("Looking up that spot…");
    geocode(q)
      .then(setSpot)
      .catch(function (err) {
        setStatus(err.message || "Could not find that place.");
      });
  });

  els.saveFav.addEventListener("click", function () {
    if (!state.spot) return;
    var exists = state.favs.some(function (f) {
      return f.name === state.spot.name && f.lat === state.spot.lat;
    });
    if (!exists) {
      state.favs.unshift(state.spot);
      state.favs = state.favs.slice(0, 8);
      writeJson(FAV_KEY, state.favs);
    }
    renderFavs();
  });

  els.gateForm.addEventListener("submit", function (event) {
    event.preventDefault();
    els.gateMsg.hidden = true;
    els.gateSubmit.disabled = true;
    var payload = {
      email: els.gateEmail.value.trim(),
      source: "conditions-app",
      website: els.gateWebsite.value || ""
    };
    fetch(SUBSCRIBE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        return res.json().then(function (data) {
          return { res: res, data: data };
        });
      })
      .then(function (out) {
        if (!out.res.ok || !out.data || out.data.ok !== true) {
          throw new Error((out.data && out.data.error) || "Could not unlock right now.");
        }
        localStorage.setItem(UNLOCK_KEY, "1");
        state.unlocked = true;
        showGate();
        if (state.spot) loadSpot(state.spot);
      })
      .catch(function (err) {
        els.gateMsg.hidden = false;
        els.gateMsg.className = "err";
        els.gateMsg.textContent = err.message || "Could not unlock right now.";
      })
      .then(function () {
        els.gateSubmit.disabled = false;
      });
  });

  window.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    state.deferredInstall = event;
    maybeShowInstall();
  });

  els.installBtn.addEventListener("click", function () {
    if (!state.deferredInstall) return;
    state.deferredInstall.prompt();
    state.deferredInstall = null;
    els.installBtn.hidden = true;
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  }

  renderFavs();
  showGate();
  if (state.spot) {
    els.query.value = state.spot.name;
    setSpot(state.spot);
  }
})();
