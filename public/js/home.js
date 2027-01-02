
(function () {
  const canvas = document.getElementById('globe');
  const ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
  if (!ctx) return;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W = 0, H = 0, DPR = 1;

  function toVec(latDeg, lonDeg) {
    const la = latDeg * Math.PI / 180, lo = lonDeg * Math.PI / 180;
    return [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)];
  }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

  const cities = {
    Hyderabad: toVec(17.4, 78.5),
    London: toVec(51.5, -0.1),
    NewYork: toVec(40.7, -74.0),
    SaoPaulo: toVec(-23.5, -46.6),
    Nairobi: toVec(-1.3, 36.8),
    Dubai: toVec(25.2, 55.3),
    Tokyo: toVec(35.7, 139.7),
    Sydney: toVec(-33.9, 151.2)
  };
  const routes = [
    ['Hyderabad', 'London'], ['Hyderabad', 'Tokyo'], ['London', 'NewYork'],
    ['NewYork', 'SaoPaulo'], ['Nairobi', 'Dubai'], ['Sydney', 'Tokyo'],
    ['London', 'Nairobi'], ['Hyderabad', 'Sydney'], ['Dubai', 'Hyderabad']
  ];
  const arcs = routes.map(function (r, i) {
    return { a: cities[r[0]], b: cities[r[1]], phase: (i * 0.37) % 1, speed: 0.7 + (i % 3) * 0.25 };
  });

  const dots = [];
  for (let lat = -72; lat <= 72; lat += 6) {
    const n = Math.max(8, Math.round(Math.cos(lat * Math.PI / 180) * 44));
    for (let i = 0; i < n; i++) dots.push(toVec(lat, (i / n) * 360 - 180));
  }

  function lift(a, b, t) {
    const d = Math.min(1, Math.max(-1, dot(a, b)));
    const om = Math.acos(d), s = Math.sin(om);
    let p;
    if (s < 1e-6) {
      p = a;
    } else {
      const k1 = Math.sin((1 - t) * om) / s, k2 = Math.sin(t * om) / s;
      p = [k1 * a[0] + k2 * b[0], k1 * a[1] + k2 * b[1], k1 * a[2] + k2 * b[2]];
    }
    const L = 1 + 0.26 * Math.sin(Math.PI * t);
    return [p[0] * L, p[1] * L, p[2] * L];
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = rect.width; H = rect.height;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }

  function frame(ms) {
    const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.40;
    const rot = reduceMotion ? 0.6 : ms * 0.00008;
    const ca = Math.cos(rot), sa = Math.sin(rot);
    const proj = function (v) {
      const xr = v[0] * ca + v[2] * sa;
      const zr = -v[0] * sa + v[2] * ca;
      return { x: cx + xr * R, y: cy - v[1] * R, z: zr };
    };

    ctx.clearRect(0, 0, W, H);

    // Atmosphere halo
    const halo = ctx.createRadialGradient(cx, cy, R * 0.7, cx, cy, R * 1.3);
    halo.addColorStop(0, 'rgba(139,92,246,0)');
    halo.addColorStop(0.7, 'rgba(59,130,246,0.18)');
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(cx, cy, R * 1.3, 0, Math.PI * 2); ctx.fill();

    // Dots (front brighter, back faint)
    for (let i = 0; i < dots.length; i++) {
      const p = proj(dots[i]);
      if (p.z > 0) {
        ctx.fillStyle = 'rgba(147,197,253,' + (0.25 + 0.75 * p.z).toFixed(3) + ')';
        ctx.beginPath(); ctx.arc(p.x, p.y, 0.9 + 0.9 * p.z, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(147,197,253,0.06)';
        ctx.fillRect(p.x, p.y, 1.2, 1.2);
      }
    }

    // Route arcs and travelling light
    const steps = 48;
    for (let k = 0; k < arcs.length; k++) {
      const arc = arcs[k];
      let prev = null;
      for (let i = 0; i <= steps; i++) {
        const p = proj(lift(arc.a, arc.b, i / steps));
        if (prev && (prev.z > -0.2 || p.z > -0.2)) {
          const zz = (prev.z + p.z) / 2;
          ctx.strokeStyle = 'rgba(139,92,246,' + Math.max(0.05, 0.15 + 0.6 * zz).toFixed(3) + ')';
          ctx.lineWidth = 1 + 0.6 * Math.max(0, zz);
          ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(p.x, p.y); ctx.stroke();
        }
        prev = p;
      }
      if (!reduceMotion) {
        const t = (arc.phase + ms * 0.00012 * arc.speed) % 1;
        const p = proj(lift(arc.a, arc.b, t));
        if (p.z > -0.1) {
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 7);
          g.addColorStop(0, 'rgba(34,211,238,0.95)');
          g.addColorStop(1, 'rgba(34,211,238,0)');
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.fill();
        }
      }
    }

    // City nodes
    for (const name in cities) {
      const p = proj(cities[name]);
      if (p.z > -0.05) {
        const alpha = 0.4 + 0.6 * Math.max(0, p.z);
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 12);
        g.addColorStop(0, 'rgba(34,211,238,' + (0.55 * alpha).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(34,211,238,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(p.x, p.y, 12, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(224,242,254,' + alpha.toFixed(3) + ')';
        ctx.beginPath(); ctx.arc(p.x, p.y, 2.4, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  function loop(ms) {
    frame(ms);
    requestAnimationFrame(loop);
  }

  resize();
  window.addEventListener('resize', function () {
    resize();
    if (reduceMotion) frame(0);
  });
  if (reduceMotion) frame(0);
  else requestAnimationFrame(loop);
})();

/* interface language picker (English / తెలుగు / हिन्दी) */
(function () {
  try {
    const slot = document.getElementById('langslot');
    if (slot && window.TW && window.TW.i18n) slot.replaceWith(window.TW.i18n.picker());
  } catch (e) { console.warn('[TW] language picker unavailable', e); }
})();

/* the Android app link appears only when the server really has the file */
(function () {
  const link = document.getElementById('apk-link');
  if (!link || !window.fetch) return;
  if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return;
  fetch('/api/config')
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (c) { if (c && c.apk) link.hidden = false; })
    .catch(function () { /* the link just stays hidden */ });
})();
