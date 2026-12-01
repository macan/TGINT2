export interface VersionSnapshotLike {
  versionIndex: number;
  set?: string | null;
  pset?: string | null;
  propAll?: any;
  data?: any;
  fetchedAt?: any;
  mtime?: any;
}

export interface ObservedViewPoint {
  rawIndex: number;
  versionIndex: number;
  mtimeMs: number;
  views: number;
  set: string | null;
  deltaViews: number | null;
  deltaMs: number | null;
  velocityPerHour: number | null;
  ageMs: number | null;
}

export interface TrajectoryCurvePoint {
  t: number;
  views: number;
}

export interface PredictedCurvePoint {
  t: number;
  views: number;
  low: number;
  high: number;
}

export interface PostViewsSummary {
  observedCount: number;
  firstViews: number | null;
  latestViews: number | null;
  totalObservedGain: number;
  predictedNowViews: number | null;
  predictedNowLow: number | null;
  predictedNowHigh: number | null;
  peakVelocityPerHour: number | null;
  avgVelocityPerHour: number | null;
  postAgeMs: number | null;
  observedSpanMs: number;
  hasPublishDate: boolean;
  hasBackcast: boolean;
  hasForecast: boolean;
  backcastAlpha: number | null;
  forecastDecayGamma: number | null;
  modelDescription: 'single-snapshot-prior' | 'multi-snapshot-saturating' | 'plateau' | 'observed-only';
}

export interface PostViewsTrajectory {
  publishTimeMs: number | null;
  nowMs: number;
  domainStartMs: number;
  domainEndMs: number;
  minViews: number;
  maxViews: number;
  maxUpperViews: number;
  observedPoints: ObservedViewPoint[];
  backcastCurve: PredictedCurvePoint[];
  observedCurve: TrajectoryCurvePoint[];
  forecastCurve: PredictedCurvePoint[];
  summary: PostViewsSummary;
}

const MIN_VALID_EPOCH_MS = Date.UTC(2012, 0, 1);

export function parseTimestampMs(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;

  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) && ms >= MIN_VALID_EPOCH_MS ? ms : null;
  }

  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return null;
    // Unix seconds vs milliseconds heuristic
    const ms = val < 1e11 ? val * 1000 : val;
    return ms >= MIN_VALID_EPOCH_MS ? Math.round(ms) : null;
  }

  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;

    // Pure numeric string (epoch seconds or ms)
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num <= 0) return null;
      const ms = num < 1e11 ? num * 1000 : num;
      return ms >= MIN_VALID_EPOCH_MS ? Math.round(ms) : null;
    }

    // Standard ISO / RFC2822 / SQL datetime
    const direct = Date.parse(trimmed);
    if (Number.isFinite(direct) && direct >= MIN_VALID_EPOCH_MS) {
      return Math.round(direct);
    }

    // Fallback for "YYYY-MM-DD HH:mm:ss" without T
    const normalized = trimmed.replace(' ', 'T');
    const parsedNorm = Date.parse(normalized);
    if (Number.isFinite(parsedNorm) && parsedNorm >= MIN_VALID_EPOCH_MS) {
      return Math.round(parsedNorm);
    }
  }

  return null;
}

export function parseViewsCount(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;

  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val < 0) return null;
    return Math.round(val);
  }

  if (typeof val === 'string') {
    const cleaned = val.trim().replace(/,/g, '').replace(/\s+/g, '');
    if (!cleaned) return null;

    const shorthand = /^(\d+(?:\.\d+)?)([kmbKMB])$/.exec(cleaned);
    if (shorthand) {
      const base = parseFloat(shorthand[1]);
      const unit = shorthand[2].toLowerCase();
      const mult = unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 1e9;
      if (Number.isFinite(base) && base >= 0) {
        return Math.round(base * mult);
      }
      return null;
    }

    const num = Number(cleaned);
    if (Number.isFinite(num) && num >= 0) {
      return Math.round(num);
    }
  }

  return null;
}

export function extractVersionMtimeMs(ver: VersionSnapshotLike): number | null {
  if (!ver) return null;
  const candidates = [
    ver.data?.mtime,
    ver.data?.data?.mtime,
    ver.propAll?.mtime,
    ver.propAll?.['x-gos-mtime'],
    ver.mtime,
    ver.fetchedAt,
  ];
  for (const c of candidates) {
    const ms = parseTimestampMs(c);
    if (ms !== null) return ms;
  }
  return null;
}

export function extractVersionViews(ver: VersionSnapshotLike): number | null {
  if (!ver) return null;
  const candidates = [
    ver.data?.views,
    ver.data?.data?.views,
    ver.propAll?.views,
  ];
  for (const c of candidates) {
    const v = parseViewsCount(c);
    if (v !== null) return v;
  }
  return null;
}

export function extractPostPublishDateMs(
  versions: VersionSnapshotLike[],
  sourcePost?: any
): number | null {
  const candidates: number[] = [];

  const pushCandidate = (raw: unknown) => {
    const ms = parseTimestampMs(raw);
    if (ms !== null) candidates.push(ms);
  };

  for (const ver of versions) {
    pushCandidate(ver?.data?.date);
    pushCandidate(ver?.data?.data?.date);
    pushCandidate(ver?.data?.created_at);
    pushCandidate(ver?.data?.data?.created_at);
  }

  if (sourcePost) {
    pushCandidate(sourcePost?.data?.date);
    pushCandidate(sourcePost?.date);
    pushCandidate(sourcePost?.data?.created_at);
  }

  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

/**
 * Fritsch-Carlson monotone cubic Hermite spline sampling across measured anchors.
 * Guarantees exact interpolation through every observed point without ringing/overshoot.
 */
function buildMonotoneHermiteCurve(
  anchors: Array<{ t: number; views: number }>,
  samplesPerSegment = 14
): TrajectoryCurvePoint[] {
  const n = anchors.length;
  if (n === 0) return [];
  if (n === 1) return [{ t: anchors[0].t, views: anchors[0].views }];
  if (n === 2) {
    return [
      { t: anchors[0].t, views: anchors[0].views },
      { t: anchors[1].t, views: anchors[1].views },
    ];
  }

  const dx: number[] = [];
  const dy: number[] = [];
  const slopes: number[] = [];

  for (let i = 0; i < n - 1; i++) {
    const dt = anchors[i + 1].t - anchors[i].t;
    const dv = anchors[i + 1].views - anchors[i].views;
    dx.push(dt);
    dy.push(dv);
    slopes.push(dt > 0 ? dv / dt : 0);
  }

  const tangents = new Array<number>(n).fill(0);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    const mPrev = slopes[i - 1];
    const mNext = slopes[i];
    if (mPrev * mNext <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / mPrev + w2 / mNext);
    }
  }

  // Fritsch-Carlson overshoot clamping
  for (let i = 0; i < n - 1; i++) {
    const m = slopes[i];
    if (Math.abs(m) < 1e-12) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / m;
      const b = tangents[i + 1] / m;
      const norm = Math.hypot(a, b);
      if (norm > 3) {
        const tau = 3 / norm;
        tangents[i] = tau * a * m;
        tangents[i + 1] = tau * b * m;
      }
    }
  }

  const curve: TrajectoryCurvePoint[] = [];
  for (let i = 0; i < n - 1; i++) {
    const t0 = anchors[i].t;
    const t1 = anchors[i + 1].t;
    const y0 = anchors[i].views;
    const y1 = anchors[i + 1].views;
    const h = t1 - t0;
    const m0 = tangents[i];
    const m1 = tangents[i + 1];

    const steps = i === n - 2 ? samplesPerSegment : samplesPerSegment;
    for (let s = 0; s < steps; s++) {
      const u = s / steps;
      const u2 = u * u;
      const u3 = u2 * u;
      const h00 = 2 * u3 - 3 * u2 + 1;
      const h10 = u3 - 2 * u2 + u;
      const h01 = -2 * u3 + 3 * u2;
      const h11 = u3 - u2;
      const val = Math.max(0, h00 * y0 + h10 * h * m0 + h01 * y1 + h11 * h * m1);
      curve.push({ t: t0 + u * h, views: val });
    }
  }
  curve.push({ t: anchors[n - 1].t, views: anchors[n - 1].views });
  return curve;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function buildPostViewsTrajectory(
  versions: VersionSnapshotLike[],
  options?: {
    sourcePost?: any;
    nowMs?: number;
  }
): PostViewsTrajectory {
  const nowMs = options?.nowMs ?? Date.now();
  const rawPublishTimeMs = extractPostPublishDateMs(versions, options?.sourcePost);

  // Extract every valid version snapshot preserving its exact true (mtime, views)
  const extracted: Array<{
    rawIndex: number;
    versionIndex: number;
    mtimeMs: number;
    views: number;
    set: string | null;
  }> = [];

  versions.forEach((ver, rawIndex) => {
    const mtimeMs = extractVersionMtimeMs(ver);
    const views = extractVersionViews(ver);
    if (mtimeMs !== null && views !== null) {
      extracted.push({
        rawIndex,
        versionIndex: ver.versionIndex ?? rawIndex + 1,
        mtimeMs,
        views,
        set: ver.set ?? null,
      });
    }
  });

  // Sort chronologically ascending by mtime (older versionIndex first if tied)
  extracted.sort((a, b) => {
    if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs;
    return b.versionIndex - a.versionIndex;
  });

  if (extracted.length === 0) {
    const fallbackStart = rawPublishTimeMs ?? nowMs - 3600_000;
    return {
      publishTimeMs: rawPublishTimeMs,
      nowMs,
      domainStartMs: fallbackStart,
      domainEndMs: Math.max(nowMs, fallbackStart + 3600_000),
      minViews: 0,
      maxViews: 0,
      maxUpperViews: 0,
      observedPoints: [],
      backcastCurve: [],
      observedCurve: [],
      forecastCurve: [],
      summary: {
        observedCount: 0,
        firstViews: null,
        latestViews: null,
        totalObservedGain: 0,
        predictedNowViews: null,
        predictedNowLow: null,
        predictedNowHigh: null,
        peakVelocityPerHour: null,
        avgVelocityPerHour: null,
        postAgeMs: rawPublishTimeMs ? Math.max(0, nowMs - rawPublishTimeMs) : null,
        observedSpanMs: 0,
        hasPublishDate: rawPublishTimeMs !== null,
        hasBackcast: false,
        hasForecast: false,
        backcastAlpha: null,
        forecastDecayGamma: null,
        modelDescription: 'observed-only',
      },
    };
  }

  // Only treat publishTimeMs as valid backcast anchor if it is before (or close to) first snapshot
  const firstObservedMtime = extracted[0].mtimeMs;
  const publishTimeMs =
    rawPublishTimeMs !== null && rawPublishTimeMs <= firstObservedMtime + 60_000
      ? Math.min(rawPublishTimeMs, firstObservedMtime)
      : rawPublishTimeMs;

  // Build observed points with deltas and velocities
  let peakVelocityPerHour: number | null = null;
  const observedPoints: ObservedViewPoint[] = extracted.map((pt, idx) => {
    const ageMs = publishTimeMs !== null ? Math.max(0, pt.mtimeMs - publishTimeMs) : null;
    if (idx === 0) {
      return {
        ...pt,
        deltaViews: null,
        deltaMs: null,
        velocityPerHour: null,
        ageMs,
      };
    }
    const prev = extracted[idx - 1];
    const deltaViews = pt.views - prev.views;
    const deltaMs = pt.mtimeMs - prev.mtimeMs;
    const velocityPerHour =
      deltaMs >= 10_000 ? (deltaViews / deltaMs) * 3_600_000 : null;
    if (velocityPerHour !== null && velocityPerHour > 0) {
      peakVelocityPerHour =
        peakVelocityPerHour === null
          ? velocityPerHour
          : Math.max(peakVelocityPerHour, velocityPerHour);
    }
    return {
      ...pt,
      deltaViews,
      deltaMs,
      velocityPerHour,
      ageMs,
    };
  });

  // Deduplicate anchors with identical timestamps (within 1s) solely for smooth spline/regression math
  const fitAnchors: Array<{ t: number; views: number }> = [];
  for (const pt of observedPoints) {
    const last = fitAnchors[fitAnchors.length - 1];
    if (last && Math.abs(pt.mtimeMs - last.t) < 1000) {
      last.views = Math.max(last.views, pt.views);
    } else {
      fitAnchors.push({ t: pt.mtimeMs, views: pt.views });
    }
  }

  const firstAnchor = fitAnchors[0];
  const latestAnchor = fitAnchors[fitAnchors.length - 1];
  const observedSpanMs = Math.max(0, latestAnchor.t - firstAnchor.t);

  // Build smooth observed curve through true anchors
  const observedCurve = buildMonotoneHermiteCurve(fitAnchors, 14);

  // 1) HISTORICAL BACKCAST: publishTimeMs -> firstAnchor.t
  const backcastCurve: PredictedCurvePoint[] = [];
  let backcastAlpha: number | null = null;
  const hasValidBackcast =
    publishTimeMs !== null && firstAnchor.t - publishTimeMs > 5_000;

  if (hasValidBackcast && publishTimeMs !== null) {
    const u1 = firstAnchor.t - publishTimeMs;
    const v1 = firstAnchor.views;

    if (v1 <= 0) {
      backcastAlpha = 0.5;
      backcastCurve.push(
        { t: publishTimeMs, views: 0, low: 0, high: 0 },
        { t: firstAnchor.t, views: 0, low: 0, high: 0 }
      );
    } else {
      // Calibrate concave power-law elasticity alpha from observed early growth
      if (fitAnchors.length >= 2) {
        const secondAnchor = fitAnchors[1];
        const u2 = secondAnchor.t - publishTimeMs;
        const v2 = secondAnchor.views;
        if (u2 > u1 * 1.01 && v2 > v1) {
          const empiricalAlpha = Math.log(v2 / v1) / Math.log(u2 / u1);
          backcastAlpha = clamp(empiricalAlpha, 0.24, 0.88);
        } else {
          // Views already saturated between first and second snapshot -> steep initial surge
          backcastAlpha = 0.30;
        }
      } else {
        // Single-snapshot empirical Telegram prior based on post age at first scrape
        const ageHours = u1 / 3_600_000;
        if (ageHours < 1) {
          backcastAlpha = 0.72;
        } else if (ageHours < 6) {
          backcastAlpha = 0.55;
        } else if (ageHours < 24) {
          backcastAlpha = 0.42;
        } else {
          backcastAlpha = 0.30;
        }
      }

      const alphaLowCurve = clamp(backcastAlpha + 0.22, 0.35, 0.96); // higher alpha = lower curve
      const alphaHighCurve = clamp(backcastAlpha - 0.16, 0.14, 0.78); // lower alpha = higher curve

      const steps = 42;
      for (let i = 0; i <= steps; i++) {
        // Non-linear sampling: denser right after publish where curve rises steeply
        const lin = i / steps;
        const s = Math.pow(lin, 1.35);
        const t = publishTimeMs + s * u1;
        const est = v1 * Math.pow(s, backcastAlpha);
        const low = v1 * Math.pow(s, alphaLowCurve);
        const high = v1 * Math.pow(s, alphaHighCurve);
        backcastCurve.push({
          t,
          views: Math.round(est),
          low: Math.round(Math.min(low, est)),
          high: Math.round(Math.min(v1, Math.max(high, est))),
        });
      }
      // Guarantee exact endpoint anchors
      backcastCurve[0] = { t: publishTimeMs, views: 0, low: 0, high: 0 };
      backcastCurve[backcastCurve.length - 1] = {
        t: firstAnchor.t,
        views: v1,
        low: v1,
        high: v1,
      };
    }
  }

  // 2) FUTURE FORECAST: latestAnchor.t -> nowMs (saturating decaying-rate projection)
  const forecastCurve: PredictedCurvePoint[] = [];
  let forecastDecayGamma: number | null = null;
  let modelDescription: PostViewsSummary['modelDescription'] = 'observed-only';
  const effectiveNowMs = Math.max(nowMs, latestAnchor.t);
  const hasForecast = effectiveNowMs - latestAnchor.t > 5_000;

  let predictedNowViews: number | null = latestAnchor.views;
  let predictedNowLow: number | null = latestAnchor.views;
  let predictedNowHigh: number | null = latestAnchor.views;

  if (hasForecast) {
    // Reference origin for age-based decay scaling
    const tRef =
      publishTimeMs !== null && publishTimeMs < firstAnchor.t
        ? publishTimeMs
        : firstAnchor.t - Math.max(3_600_000, observedSpanMs * 0.5);

    const uLatest = Math.max(60_000, latestAnchor.t - tRef);
    const uNow = Math.max(uLatest, effectiveNowMs - tRef);

    let rateAtLatest = 0; // views per ms
    let gamma = 1.45; // decay exponent (> 1 guarantees bounded asymptotic saturation)

    if (fitAnchors.length >= 2) {
      modelDescription = 'multi-snapshot-saturating';

      // Collect recent intervals (up to last 4) and compute exponentially weighted slope
      const intervalCount = Math.min(4, fitAnchors.length - 1);
      const startIdx = fitAnchors.length - 1 - intervalCount;
      const intervalSlopes: Array<{ uMid: number; slope: number; dt: number }> = [];

      for (let i = startIdx; i < fitAnchors.length - 1; i++) {
        const dt = fitAnchors[i + 1].t - fitAnchors[i].t;
        const dv = fitAnchors[i + 1].views - fitAnchors[i].views;
        if (dt > 0) {
          const uMid = Math.max(60_000, (fitAnchors[i].t + fitAnchors[i + 1].t) / 2 - tRef);
          intervalSlopes.push({ uMid, slope: Math.max(0, dv / dt), dt });
        }
      }

      if (intervalSlopes.length > 0) {
        const lastInterval = intervalSlopes[intervalSlopes.length - 1];
        if (lastInterval.slope <= 0) {
          // Latest snapshot showed zero view growth -> plateau
          rateAtLatest = 0;
          gamma = 1.9;
          modelDescription = 'plateau';
        } else {
          // Weighted blend favoring the latest observed velocity
          let weightSum = 0;
          let slopeSum = 0;
          intervalSlopes.forEach((seg, idx) => {
            const recencyWeight = Math.pow(2.4, idx);
            weightSum += recencyWeight;
            slopeSum += seg.slope * recencyWeight;
          });
          // Favor latest interval strongly so tangent matches visual trajectory cleanly
          const weightedSlope = slopeSum / weightSum;
          rateAtLatest = 0.65 * lastInterval.slope + 0.35 * weightedSlope;

          // Estimate deceleration gamma if we have >= 2 positive-slope intervals
          if (intervalSlopes.length >= 2) {
            const prevSeg = intervalSlopes[intervalSlopes.length - 2];
            if (prevSeg.slope > 0 && lastInterval.uMid > prevSeg.uMid * 1.02) {
              const ratioSlope = prevSeg.slope / lastInterval.slope;
              const ratioAge = lastInterval.uMid / prevSeg.uMid;
              if (ratioSlope > 1) {
                const empiricalGamma = Math.log(ratioSlope) / Math.log(ratioAge);
                gamma = clamp(empiricalGamma, 1.18, 2.35);
              } else {
                // Still accelerating or steady -> gentle conservative decay
                gamma = 1.22;
              }
            }
          }
        }
      }
    } else {
      // Single observed snapshot: derive tangent from calibrated backcast prior
      modelDescription = 'single-snapshot-prior';
      const alpha = backcastAlpha ?? 0.45;
      rateAtLatest = latestAnchor.views > 0 ? (alpha * latestAnchor.views) / uLatest : 0;
      gamma = 1.50;
    }

    // Safety cap: instantaneous forecast rate cannot exceed realistic Telegram burst ratio
    const maxPlausibleRate =
      latestAnchor.views > 0
        ? (latestAnchor.views * 1.2) / Math.max(uLatest, 1_800_000)
        : 0;
    rateAtLatest = Math.min(rateAtLatest, maxPlausibleRate);

    forecastDecayGamma = gamma;

    const integrateDelta = (u: number, r0: number, g: number): number => {
      if (r0 <= 0 || u <= uLatest) return 0;
      const gMinus1 = Math.max(0.08, g - 1);
      return ((r0 * uLatest) / gMinus1) * (1 - Math.pow(uLatest / u, gMinus1));
    };

    const uncertaintyScale = fitAnchors.length === 1 ? 0.45 : fitAnchors.length === 2 ? 0.32 : 0.24;
    const gammaLow = gamma + 0.55;
    const gammaHigh = Math.max(1.10, gamma - 0.30);
    const rateLow = rateAtLatest * (1 - uncertaintyScale);
    const rateHigh = rateAtLatest * (1 + uncertaintyScale * 1.15);

    const steps = 42;
    const forecastSpan = uNow - uLatest;
    for (let i = 0; i <= steps; i++) {
      const lin = i / steps;
      // Slightly denser near latest observed anchor
      const s = Math.pow(lin, 1.2);
      const u = uLatest + s * forecastSpan;
      const t = latestAnchor.t + s * forecastSpan;

      const deltaMid = integrateDelta(u, rateAtLatest, gamma);
      const deltaLow = integrateDelta(u, rateLow, gammaLow);
      let deltaHigh = integrateDelta(u, rateHigh, gammaHigh);

      // Even for plateaued posts, allow a tiny subtle upper uncertainty hairline
      if (rateAtLatest === 0 && latestAnchor.views > 0) {
        const tinyMargin =
          latestAnchor.views * 0.015 * Math.sqrt(s) * Math.min(1, forecastSpan / (24 * 3_600_000));
        deltaHigh = Math.max(deltaHigh, tinyMargin);
      }

      const midViews = latestAnchor.views + deltaMid;
      const lowViews = Math.max(latestAnchor.views, latestAnchor.views + Math.min(deltaLow, deltaMid));
      const highViews = Math.max(midViews, latestAnchor.views + deltaHigh);

      forecastCurve.push({
        t,
        views: Math.round(midViews),
        low: Math.round(lowViews),
        high: Math.round(highViews),
      });
    }

    // Exact anchor at start of forecast
    forecastCurve[0] = {
      t: latestAnchor.t,
      views: latestAnchor.views,
      low: latestAnchor.views,
      high: latestAnchor.views,
    };

    const endPt = forecastCurve[forecastCurve.length - 1];
    predictedNowViews = endPt.views;
    predictedNowLow = endPt.low;
    predictedNowHigh = endPt.high;
  }

  // Compute global bounds across all segments
  const domainStartMs = hasValidBackcast && publishTimeMs !== null
    ? publishTimeMs
    : firstAnchor.t;
  const domainEndMs = hasForecast
    ? effectiveNowMs
    : latestAnchor.t;

  let maxViews = 0;
  let maxUpperViews = 0;
  let minViews = Number.POSITIVE_INFINITY;

  for (const pt of observedPoints) {
    if (pt.views > maxViews) maxViews = pt.views;
    if (pt.views > maxUpperViews) maxUpperViews = pt.views;
    if (pt.views < minViews) minViews = pt.views;
  }
  for (const pt of backcastCurve) {
    if (pt.views > maxViews) maxViews = pt.views;
    if (pt.high > maxUpperViews) maxUpperViews = pt.high;
    if (pt.low < minViews) minViews = pt.low;
  }
  for (const pt of forecastCurve) {
    if (pt.views > maxViews) maxViews = pt.views;
    if (pt.high > maxUpperViews) maxUpperViews = pt.high;
    if (pt.low < minViews) minViews = pt.low;
  }
  if (!Number.isFinite(minViews)) minViews = 0;

  const totalObservedGain = latestAnchor.views - firstAnchor.views;
  const avgVelocityPerHour =
    observedSpanMs >= 10_000
      ? (totalObservedGain / observedSpanMs) * 3_600_000
      : publishTimeMs !== null && latestAnchor.t - publishTimeMs >= 10_000
      ? (latestAnchor.views / (latestAnchor.t - publishTimeMs)) * 3_600_000
      : null;

  return {
    publishTimeMs,
    nowMs: effectiveNowMs,
    domainStartMs,
    domainEndMs: domainEndMs > domainStartMs ? domainEndMs : domainStartMs + 3_600_000,
    minViews: Math.min(0, minViews),
    maxViews,
    maxUpperViews,
    observedPoints,
    backcastCurve,
    observedCurve,
    forecastCurve,
    summary: {
      observedCount: observedPoints.length,
      firstViews: firstAnchor.views,
      latestViews: latestAnchor.views,
      totalObservedGain,
      predictedNowViews,
      predictedNowLow,
      predictedNowHigh,
      peakVelocityPerHour,
      avgVelocityPerHour,
      postAgeMs: publishTimeMs !== null ? Math.max(0, effectiveNowMs - publishTimeMs) : null,
      observedSpanMs,
      hasPublishDate: publishTimeMs !== null,
      hasBackcast: backcastCurve.length >= 2,
      hasForecast: forecastCurve.length >= 2,
      backcastAlpha,
      forecastDecayGamma,
      modelDescription,
    },
  };
}

/**
 * Sample any timestamp t across the unified trajectory (backcast, observed, or forecast)
 * for continuous hover crosshair readouts.
 */
export function sampleTrajectoryAtTime(
  trajectory: PostViewsTrajectory,
  t: number
): {
  segment: 'backcast' | 'observed' | 'forecast';
  views: number;
  low?: number;
  high?: number;
} | null {
  const { backcastCurve, observedCurve, forecastCurve, observedPoints } = trajectory;
  if (observedPoints.length === 0) return null;

  const firstObsT = observedPoints[0].mtimeMs;
  const lastObsT = observedPoints[observedPoints.length - 1].mtimeMs;

  if (t < firstObsT && backcastCurve.length >= 2) {
    const pt = interpolatePredicted(backcastCurve, t);
    return { segment: 'backcast', ...pt };
  }

  if (t > lastObsT && forecastCurve.length >= 2) {
    const pt = interpolatePredicted(forecastCurve, t);
    return { segment: 'forecast', ...pt };
  }

  if (observedCurve.length >= 2) {
    const views = interpolateCurve(observedCurve, t);
    return { segment: 'observed', views };
  }

  return { segment: 'observed', views: observedPoints[0].views };
}

function interpolateCurve(pts: TrajectoryCurvePoint[], t: number): number {
  if (t <= pts[0].t) return pts[0].views;
  if (t >= pts[pts.length - 1].t) return pts[pts.length - 1].views;
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  const dt = b.t - a.t;
  if (dt <= 0) return a.views;
  const ratio = (t - a.t) / dt;
  return Math.round(a.views + (b.views - a.views) * ratio);
}

function interpolatePredicted(
  pts: PredictedCurvePoint[],
  t: number
): { views: number; low: number; high: number } {
  if (t <= pts[0].t) {
    return { views: pts[0].views, low: pts[0].low, high: pts[0].high };
  }
  const last = pts[pts.length - 1];
  if (t >= last.t) {
    return { views: last.views, low: last.low, high: last.high };
  }
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  const dt = b.t - a.t;
  if (dt <= 0) return { views: a.views, low: a.low, high: a.high };
  const ratio = (t - a.t) / dt;
  return {
    views: Math.round(a.views + (b.views - a.views) * ratio),
    low: Math.round(a.low + (b.low - a.low) * ratio),
    high: Math.round(a.high + (b.high - a.high) * ratio),
  };
}
