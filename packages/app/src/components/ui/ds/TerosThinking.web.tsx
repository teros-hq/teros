// @ts-nocheck — verbatim port of the design system's TerosThinking.js (DS v0.3.0,
// design-system/components/TerosThinking.js, by Relajaelcoco). Keep it a copy: when the DS
// file changes, paste the new body here rather than editing this one.
/**
 * TerosThinking (web) — the live dot that shows an agent is working. A head
 * drifts inside a circular area leaving a trail in the brand sequence, and
 * pulses at random. No box, no border, no background — only the dot. The
 * canvas fills its parent: give it a box ~3.5× the dot size.
 */
import { createElement, useEffect, useRef } from "react"

// colors.essentials, in order: Mint/200, Purple/300, Yellow/200, Purple/200
const ESSENTIALS = ["#1EFFCE", "#6F27FF", "#FFFFB0", "#9C6BFF"]

export const TerosThinking = (function () {
  // The brand sequence as RGB triples, read from the hexes rather than typed.
  const GROUP = ESSENTIALS.map((hex) => {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  });

  const SUBSTEP_PX = 8;
  const MAX_SUBSTEPS = 80;
  const BLUR_QUANT = 6;
  const TRAIL_RELEASE_TAU = 600;
  const MIN_SPEED_MUL = 0.3;
  const SPEED_SWING = 1.5;

  function colorAtPhase(group, phase) {
    const n = group.length;
    let p = phase % n;
    if (p < 0) p += n;
    const i0 = Math.floor(p);
    const i1 = (i0 + 1) % n;
    const f = p - i0;
    const a = group[i0];
    const b = group[i1];
    const r = Math.round(a[0] + (b[0] - a[0]) * f);
    const g = Math.round(a[1] + (b[1] - a[1]) * f);
    const bl = Math.round(a[2] + (b[2] - a[2]) * f);
    return `rgb(${r},${g},${bl})`;
  }

  function angDiff(a, b) {
    let d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  return function TerosThinking(props) {
    const {
      size = 18, area = 0.5, colorStep = 48, trailDuration = 0.2,
      speed = 1.4, speedVar = 0.9,
      pulseScale = 1.4, pulseBlur = 3, pulseTrail = 0.6,
      pulseDuration = 1.1, pulseMinGap = 2.5, pulseMaxGap = 7,
      style,
    } = props;

    // ⚠️ REDUCED MOTION IS THE STILL FALLBACK, and it replaces a check for
    // "is this a static render?" that belonged to the canvas this came from.
    // The still frame was already built; it just needed the right question.
    const still = typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false;

    const canvasRef = useRef(null);

    useEffect(() => {
      if (still) return;
      if (typeof window === 'undefined') return;
      if (!canvasRef.current) return;

      const cnv = canvasRef.current;
      const ctxMaybe = cnv.getContext('2d');
      if (!ctxMaybe) return;
      const context = ctxMaybe;

      let width = 0;
      let height = 0;
      function resize() {
        const dpr = window.devicePixelRatio || 1;
        width = cnv.clientWidth || cnv.offsetWidth || 1;
        height = cnv.clientHeight || cnv.offsetHeight || 1;
        cnv.width = Math.floor(width * dpr);
        cnv.height = Math.floor(height * dpr);
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      resize();
      window.addEventListener('resize', resize);
      let ro = null;
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(resize);
        ro.observe(cnv);
      }

      const rnd = () => Math.random();
      const R = Math.max(1, size * Math.max(0.01, area));
      const baseSpeed = R * 0.0017 * Math.max(0.01, speed);
      const wu = baseSpeed / R;
      const noiseW = 0.0012 * Math.max(0.01, speed);

      const fs = [noiseW * 0.45, noiseW * 0.8];
      const ampS = [0.6, 0.4];
      const ps = [rnd() * 6.283, rnd() * 6.283];
      function speedNoise(t) {
        return ampS[0] * Math.sin(fs[0] * t + ps[0]) + ampS[1] * Math.sin(fs[1] * t + ps[1]);
      }

      const dnf = [noiseW * 0.6, noiseW * 1.1];
      const dp = [rnd() * 6.283, rnd() * 6.283];
      function driftNoise(t) {
        return 0.6 * Math.sin(dnf[0] * t + dp[0]) + 0.4 * Math.sin(dnf[1] * t + dp[1]);
      }

      let relX = 0, relY = 0;
      let heading = rnd() * 6.283;
      let omega = 0;
      let spin = rnd() < 0.5 ? -1 : 1;
      let spinEnd = 0;
      let regime = 'drift';
      let regimeEnd = 0;
      let waveFreq = 0, wavePhase = 0;
      let uSign = 1, eightSign = 1;
      let eightAmpCur = 3 * wu;
      let eightPeriodCur = (2 * Math.PI) / (3 * wu);
      let eightFlipT = 0;

      function pickRegime(t) {
        const r = rnd();
        if (r < 0.3) {
          regime = 'drift'; regimeEnd = t + 900 + rnd() * 1400;
        } else if (r < 0.48) {
          regime = 'wave';
          waveFreq = noiseW * (1.3 + rnd() * 2.4);
          wavePhase = rnd() * 6.283;
          regimeEnd = t + 1100 + rnd() * 1600;
        } else if (r < 0.78) {
          regime = 'eight';
          eightAmpCur = wu * (2.5 + rnd() * 1.3);
          eightPeriodCur = (2 * Math.PI) / eightAmpCur;
          eightSign = rnd() < 0.5 ? -1 : 1;
          eightFlipT = t + eightPeriodCur;
          const lobes = 2 + Math.floor(rnd() * 3);
          regimeEnd = t + lobes * eightPeriodCur;
        } else if (r < 0.92) {
          regime = 'loop'; regimeEnd = t + 800 + rnd() * 1300;
        } else {
          regime = 'uturn';
          uSign = rnd() < 0.5 ? -1 : 1;
          regimeEnd = t + 240 + rnd() * 320;
        }
      }

      function omegaTarget(t) {
        if (regime === 'wave') return 1.4 * wu * Math.sin(waveFreq * t + wavePhase);
        if (regime === 'eight') return eightSign * eightAmpCur;
        if (regime === 'loop') return spin * 2 * wu;
        if (regime === 'uturn') return uSign * 6 * wu;
        const mag = 0.725 + 0.275 * driftNoise(t);
        return spin * mag * wu;
      }

      const points = [];
      let headX = 0, headY = 0;
      let initialized = false;
      let phase = 0;
      let trailMsState = Math.max(0, trailDuration * 1e3);
      let pulseStart = -1;
      let nextPulseT = -1;
      const minGapMs = Math.max(0, pulseMinGap) * 1e3;
      const maxGapMs = Math.max(minGapMs, pulseMaxGap * 1e3);
      const pulseDurMs = Math.max(1, pulseDuration * 1e3);
      function randGap() { return minGapMs + rnd() * (maxGapMs - minGapMs); }

      const stepPx = Math.max(1, colorStep);
      let raf = 0;
      let lastT = 0;

      function frame(t) {
        raf = window.requestAnimationFrame(frame);
        if (lastT === 0) lastT = t;
        const prevT = lastT;
        let dt = t - prevT;
        lastT = t;
        if (dt > 100) dt = 100;
        const span = Math.min(Math.max(0, t - prevT), 100);

        const cx = width / 2;
        const cy = height / 2;

        if (t >= spinEnd) { spin = -spin; spinEnd = t + 1500 + rnd() * 2800; }
        if (t >= regimeEnd) pickRegime(t);
        if (regime === 'eight' && t >= eightFlipT) { eightSign = -eightSign; eightFlipT += eightPeriodCur; }

        const oTau = regime === 'uturn' ? 90 : 220;
        const oAlpha = 1 - Math.exp(-dt / oTau);
        omega += (omegaTarget(t) - omega) * oAlpha;

        const dist = Math.hypot(relX, relY);
        const distR = dist / R;
        let contain = 0;
        if (distR > 0.72) {
          const toC = Math.atan2(-relY, -relX);
          const d = angDiff(toC, heading);
          const k = Math.min(1, (distR - 0.72) / 0.28);
          contain = d * k * (10 * wu);
        }
        heading += (omega + contain) * dt;

        const speedMul = Math.max(MIN_SPEED_MUL, 1 + speedVar * SPEED_SWING * speedNoise(t));
        const s = baseSpeed * speedMul;
        relX += Math.cos(heading) * s * dt;
        relY += Math.sin(heading) * s * dt;
        const dd = Math.hypot(relX, relY);
        if (dd > R) { relX *= R / dd; relY *= R / dd; }

        const nx = cx + relX;
        const ny = cy + relY;

        let pulse = 0;
        if (nextPulseT < 0) nextPulseT = t + randGap();
        if (pulseStart < 0 && t >= nextPulseT) pulseStart = t;
        if (pulseStart >= 0) {
          const e = (t - pulseStart) / pulseDurMs;
          if (e >= 1) { pulseStart = -1; nextPulseT = t + randGap(); }
          else { pulse = Math.sin(Math.PI * e); }
        }
        const curBlur = pulse * pulseBlur;

        const targetTrailMs = Math.max(0, (trailDuration + pulse * pulseTrail) * 1e3);
        if (targetTrailMs >= trailMsState) {
          trailMsState = targetTrailMs;
        } else {
          const rel = 1 - Math.exp(-dt / TRAIL_RELEASE_TAU);
          trailMsState += (targetTrailMs - trailMsState) * rel;
        }

        if (!initialized) {
          headX = nx; headY = ny; initialized = true;
          points.push({ x: headX, y: headY, t, color: colorAtPhase(GROUP, phase), blur: curBlur });
        } else {
          const fromX = headX, fromY = headY;
          const moved = Math.hypot(nx - fromX, ny - fromY);
          const sub = Math.max(1, Math.min(MAX_SUBSTEPS, Math.ceil(moved / SUBSTEP_PX)));
          const phaseBefore = phase;
          const phaseTotal = moved / stepPx;
          for (let k = 1; k <= sub; k++) {
            const f = k / sub;
            const pt = t - span * (1 - f);
            points.push({
              x: fromX + (nx - fromX) * f,
              y: fromY + (ny - fromY) * f,
              t: pt,
              color: colorAtPhase(GROUP, phaseBefore + phaseTotal * f),
              blur: curBlur,
            });
          }
          phase = phaseBefore + phaseTotal;
          headX = nx; headY = ny;
        }

        const cutoff = t - trailMsState;
        while (points.length && points[0].t < cutoff) points.shift();

        context.clearRect(0, 0, width, height);
        if (points.length === 0) return;

        context.globalAlpha = 1;
        context.lineCap = 'round';
        context.lineJoin = 'round';
        context.lineWidth = size;
        context.filter = 'none';

        // Segments are grouped by quantised blur so the canvas filter is set
        // once per run instead of once per segment — the filter is the
        // expensive part, and a trail is hundreds of segments.
        const segs = [];
        for (let i = 0; i < points.length - 1; i++) {
          const a = points[i], b = points[i + 1];
          if (a.x === b.x && a.y === b.y) continue;
          const sb = (a.blur + b.blur) / 2;
          const q = sb <= 0.5 ? 0 : Math.round(sb / BLUR_QUANT) * BLUR_QUANT;
          segs.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, c0: a.color, c1: b.color, q });
        }

        let i = 0;
        while (i < segs.length) {
          const q = segs[i].q;
          let j = i;
          while (j < segs.length && segs[j].q === q) j++;
          if (q === 0) {
            context.filter = 'none';
            for (let k = i; k < j; k++) {
              const s2 = segs[k];
              const grad = context.createLinearGradient(s2.ax, s2.ay, s2.bx, s2.by);
              grad.addColorStop(0, s2.c0);
              grad.addColorStop(1, s2.c1);
              context.strokeStyle = grad;
              context.beginPath();
              context.moveTo(s2.ax, s2.ay);
              context.lineTo(s2.bx, s2.by);
              context.stroke();
            }
          } else {
            context.filter = `blur(${q}px)`;
            const s0 = segs[i], s1 = segs[j - 1];
            const grad = context.createLinearGradient(s0.ax, s0.ay, s1.bx, s1.by);
            grad.addColorStop(0, s0.c0);
            grad.addColorStop(1, s1.c1);
            context.strokeStyle = grad;
            context.beginPath();
            context.moveTo(s0.ax, s0.ay);
            for (let k = i; k < j; k++) context.lineTo(segs[k].bx, segs[k].by);
            context.stroke();
          }
          i = j;
        }

        const headColor = points[points.length - 1].color;
        const scale = 1 + pulse * (pulseScale - 1);
        const r = (size / 2) * scale;
        context.filter = curBlur > 0.5 ? `blur(${curBlur}px)` : 'none';
        context.fillStyle = headColor;
        context.beginPath();
        context.arc(headX, headY, r, 0, Math.PI * 2);
        context.fill();
        context.filter = 'none';
      }

      raf = window.requestAnimationFrame(frame);
      return () => {
        window.cancelAnimationFrame(raf);
        window.removeEventListener('resize', resize);
        if (ro) ro.disconnect();
      };
    }, [still, size, area, colorStep, trailDuration, speed, speedVar,
        pulseScale, pulseBlur, pulseTrail, pulseDuration, pulseMinGap, pulseMaxGap]);

    // Plain `createElement`, no JSX: this file is served to the browser as a
    // module, so nothing transpiles it on the way in.
    if (still) {
      const first = ESSENTIALS[0];
      return createElement(
        'div',
        { style: { ...style, width: '100%', height: '100%', display: 'flex',
                   alignItems: 'center', justifyContent: 'center', overflow: 'hidden' } },
        createElement('div', {
          style: { width: size, height: size, borderRadius: '50%', background: first },
        })
      );
    }

    return createElement('canvas', {
      ref: canvasRef,
      'aria-hidden': true,
      style: { width: '100%', height: '100%', display: 'block', pointerEvents: 'none' },
    });
  }

})()
