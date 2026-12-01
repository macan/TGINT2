/**
 * Trajectory & damped-drift forecast modeling for Channel Profile Version History member counts.
 *
 * Unlike post views (which always start at 0 at publish time and grow monotonically),
 * channel member/subscriber counts can both grow and decline (churn), and historical snapshots
 * often begin well after channel creation.
 *
 * Strategy:
 * - Plot EVERY true observed (mtime, members) snapshot accurately.
 * - Connect observed snapshots with a Fritsch-Carlson monotone cubic Hermite spline
 *   that follows both growth and churn cleanly without ringing/overshoot.
 * - Project a damped-drift trend from the latest observed snapshot to `nowMs`:
 *     M(t) = M_k + r_k * tau * (1 - exp(-(t - t_k) / tau))
 *   where r_k is an exponentially weighted recent rate (members/ms, positive or negative)
 *   and tau is a conservative damping horizon calibrated to the observed span, clamped >= 0.
 * - Compute a volatility-aware confidence band (low..high) widening with sqrt(delta_t).
 */

import {
  extractVersionMtimeMs,
  parseViewsCount,
  type VersionSnapshotLike,
} from './postViewsTrajectory';

export interface ObservedMemberPoint {
  rawIndex: number;
  versionIndex: number;
  mtimeMs: number;
  members: number;
  set: string | null;
  deltaMembers: number | null;
  deltaPercent: number | null;
  deltaMs: number | null;
  ratePerDay: number | null;
}

export interface MemberCurvePoint {
  t: number;
  members: number;
}

export interface PredictedMemberPoint {
  t: number;
  members: number;
  low: number;
  high: number;
}

export interface ChannelMembersSummary {
  observedCount: number;
  earliestMembers: number | null;
  latestMembers: number | null;
  netChange: number;
  netChangePercent: number | null;
  minMembers: number | null;
  maxMembers: number | null;
  avgRatePerDay: number | null;
  recentRatePerDay: number | null;
  predictedNowMembers: number | null;
  predictedNowLow: number | null;
  predictedNowHigh: number | null;
  observedSpanMs: number;
  hasForecast: boolean;
  trendDirection: 'growing' | 'declining' | 'stable';
  modelDescription: 'damped-drift' | 'stable-plateau' | 'single-snapshot' | 'observed-only';
}

export interface ChannelMembersTrajectory {
  nowMs: number;
  domainStartMs: number;
  domainEndMs: number;
  minObservedMembers: number;
  maxObservedMembers: number;
  minAllMembers: number;
  maxAllMembers: number;
  observedPoints: ObservedMemberPoint[];
  observedCurve: MemberCurvePoint[];
  forecastCurve: PredictedMemberPoint[];
  summary: ChannelMembersSummary;
}

const DAY_MS = 86_400_000;

export function extractVersionMembers(ver: VersionSnapshotLike): number | null {
  if (!ver) return null;
  const candidates = [
    ver.data?.members,
    ver.data?.subscribers,
    ver.data?.participants_count,
    ver.data?.members_count,
    ver.data?.member_count,
    ver.data?.subscribers_count,
    ver.data?.data?.members,
    ver.data?.data?.subscribers,
    ver.data?.data?.participants_count,
    ver.data?.data?.members_count,
    ver.propAll?.members,
    ver.propAll?.subscribers,
    ver.propAll?.participants_count,
  ];
  for (const c of candidates) {
    const val = parseViewsCount(c);
    if (val !== null) return val;
  }
  return null;
}

/**
 * Fritsch-Carlson piecewise monotone cubic Hermite spline.
 * Faithfully interpolates both upward growth and downward drops without artificial overshoot.
 */
function buildMonotoneHermiteCurve(
  anchors: Array<{ t: number; members: number }>,
  samplesPerSegment = 14
): MemberCurvePoint[] {
  const n = anchors.length;
  if (n === 0) return [];
  if (n === 1) return [{ t: anchors[0].t, members: anchors[0].members }];
  if (n === 2) {
    return [
      { t: anchors[0].t, members: anchors[0].members },
      { t: anchors[1].t, members: anchors[1].members },
    ];
  }

  const dx: number[] = [];
  const slopes: number[] = [];

  for (let i = 0; i < n - 1; i++) {
    const dt = anchors[i + 1].t - anchors[i].t;
    const dm = anchors[i + 1].members - anchors[i].members;
    dx.push(dt);
    slopes.push(dt > 0 ? dm / dt : 0);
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

  const curve: MemberCurvePoint[] = [];
  for (let i = 0; i < n - 1; i++) {
    const t0 = anchors[i].t;
    const t1 = anchors[i + 1].t;
    const y0 = anchors[i].members;
    const y1 = anchors[i + 1].members;
    const h = t1 - t0;
    const m0 = tangents[i];
    const m1 = tangents[i + 1];

    for (let s = 0; s < samplesPerSegment; s++) {
      const u = s / samplesPerSegment;
      const u2 = u * u;
      const u3 = u2 * u;
      const h00 = 2 * u3 - 3 * u2 + 1;
      const h10 = u3 - 2 * u2 + u;
      const h01 = -2 * u3 + 3 * u2;
      const h11 = u3 - u2;
      const val = Math.max(0, h00 * y0 + h10 * h * m0 + h01 * y1 + h11 * h * m1);
      curve.push({ t: t0 + u * h, members: val });
    }
  }
  curve.push({ t: anchors[n - 1].t, members: anchors[n - 1].members });
  return curve;
}

export function buildChannelMembersTrajectory(
  versions: VersionSnapshotLike[],
  options?: {
    nowMs?: number;
  }
): ChannelMembersTrajectory {
  const nowMs = options?.nowMs ?? Date.now();

  const extracted: Array<{
    rawIndex: number;
    versionIndex: number;
    mtimeMs: number;
    members: number;
    set: string | null;
  }> = [];

  versions.forEach((ver, rawIndex) => {
    const mtimeMs = extractVersionMtimeMs(ver);
    const members = extractVersionMembers(ver);
    if (mtimeMs !== null && members !== null) {
      extracted.push({
        rawIndex,
        versionIndex: ver.versionIndex ?? rawIndex + 1,
        mtimeMs,
        members,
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
    return {
      nowMs,
      domainStartMs: nowMs - DAY_MS,
      domainEndMs: nowMs,
      minObservedMembers: 0,
      maxObservedMembers: 0,
      minAllMembers: 0,
      maxAllMembers: 0,
      observedPoints: [],
      observedCurve: [],
      forecastCurve: [],
      summary: {
        observedCount: 0,
        earliestMembers: null,
        latestMembers: null,
        netChange: 0,
        netChangePercent: null,
        minMembers: null,
        maxMembers: null,
        avgRatePerDay: null,
        recentRatePerDay: null,
        predictedNowMembers: null,
        predictedNowLow: null,
        predictedNowHigh: null,
        observedSpanMs: 0,
        hasForecast: false,
        trendDirection: 'stable',
        modelDescription: 'observed-only',
      },
    };
  }

  let minObs = Number.POSITIVE_INFINITY;
  let maxObs = 0;

  const observedPoints: ObservedMemberPoint[] = extracted.map((pt, idx) => {
    if (pt.members < minObs) minObs = pt.members;
    if (pt.members > maxObs) maxObs = pt.members;

    if (idx === 0) {
      return {
        ...pt,
        deltaMembers: null,
        deltaPercent: null,
        deltaMs: null,
        ratePerDay: null,
      };
    }

    const prev = extracted[idx - 1];
    const deltaMembers = pt.members - prev.members;
    const deltaPercent = prev.members > 0 ? (deltaMembers / prev.members) * 100 : null;
    const deltaMs = pt.mtimeMs - prev.mtimeMs;
    const ratePerDay = deltaMs >= 60_000 ? (deltaMembers / deltaMs) * DAY_MS : null;

    return {
      ...pt,
      deltaMembers,
      deltaPercent,
      deltaMs,
      ratePerDay,
    };
  });

  // Deduplicate timestamps within 1s solely for smooth spline/drift fitting
  const fitAnchors: Array<{ t: number; members: number }> = [];
  for (const pt of observedPoints) {
    const last = fitAnchors[fitAnchors.length - 1];
    if (last && Math.abs(pt.mtimeMs - last.t) < 1000) {
      last.members = pt.members;
    } else {
      fitAnchors.push({ t: pt.mtimeMs, members: pt.members });
    }
  }

  const firstAnchor = fitAnchors[0];
  const latestAnchor = fitAnchors[fitAnchors.length - 1];
  const observedSpanMs = Math.max(0, latestAnchor.t - firstAnchor.t);
  const netChange = latestAnchor.members - firstAnchor.members;
  const netChangePercent =
    firstAnchor.members > 0 ? (netChange / firstAnchor.members) * 100 : null;
  const avgRatePerDay =
    observedSpanMs >= 60_000 ? (netChange / observedSpanMs) * DAY_MS : null;

  const observedCurve = buildMonotoneHermiteCurve(fitAnchors, 14);

  // Compute exponentially weighted recent drift rate (members/ms) & volatility
  let recentRatePerMs = 0;
  let slopeVolatilityPerMs = 0;

  if (fitAnchors.length >= 2) {
    const lookback = Math.min(5, fitAnchors.length - 1);
    const startIdx = fitAnchors.length - 1 - lookback;
    const slopes: number[] = [];
    const weights: number[] = [];

    for (let i = startIdx; i < fitAnchors.length - 1; i++) {
      const dt = fitAnchors[i + 1].t - fitAnchors[i].t;
      const dm = fitAnchors[i + 1].members - fitAnchors[i].members;
      if (dt >= 60_000) {
        slopes.push(dm / dt);
        weights.push(Math.pow(2.1, i - startIdx));
      }
    }

    if (slopes.length > 0) {
      let wSum = 0;
      let weightedSum = 0;
      for (let i = 0; i < slopes.length; i++) {
        wSum += weights[i];
        weightedSum += slopes[i] * weights[i];
      }
      const meanSlope = weightedSum / wSum;
      const lastSlope = slopes[slopes.length - 1];
      recentRatePerMs = 0.6 * lastSlope + 0.4 * meanSlope;

      // Measure slope dispersion for realistic uncertainty band
      let varSum = 0;
      for (let i = 0; i < slopes.length; i++) {
        const diff = slopes[i] - meanSlope;
        varSum += weights[i] * diff * diff;
      }
      slopeVolatilityPerMs = Math.sqrt(varSum / wSum);
    }
  }

  const recentRatePerDay = fitAnchors.length >= 2 ? recentRatePerMs * DAY_MS : null;

  // Damped-drift forecast from latest observed snapshot -> nowMs
  const effectiveNowMs = Math.max(nowMs, latestAnchor.t);
  const forecastSpanMs = effectiveNowMs - latestAnchor.t;
  const hasForecast = forecastSpanMs > 60_000;

  const forecastCurve: PredictedMemberPoint[] = [];
  let predictedNowMembers: number | null = latestAnchor.members;
  let predictedNowLow: number | null = latestAnchor.members;
  let predictedNowHigh: number | null = latestAnchor.members;
  let modelDescription: ChannelMembersSummary['modelDescription'] = 'observed-only';

  if (hasForecast) {
    if (fitAnchors.length === 1) {
      modelDescription = 'single-snapshot';
    } else if (Math.abs(recentRatePerMs * DAY_MS) < 0.25) {
      modelDescription = 'stable-plateau';
    } else {
      modelDescription = 'damped-drift';
    }

    // Damping horizon scales conservatively with observed history span (min 7d, max 90d)
    const dampingTauMs = Math.max(
      7 * DAY_MS,
      Math.min(90 * DAY_MS, Math.max(observedSpanMs * 0.75, 14 * DAY_MS))
    );

    // Guardrail: cap total damped projection to +/- 35% of latest member count so noisy short intervals never explode
    const maxAllowedDelta = Math.max(50, latestAnchor.members * 0.35);

    const steps = 40;
    for (let i = 0; i <= steps; i++) {
      const s = i / steps;
      const dt = s * forecastSpanMs;
      const t = latestAnchor.t + dt;

      const effectiveHorizon = dampingTauMs * (1 - Math.exp(-dt / dampingTauMs));
      let rawDelta = recentRatePerMs * effectiveHorizon;
      rawDelta = Math.max(-maxAllowedDelta, Math.min(maxAllowedDelta, rawDelta));

      const mid = Math.max(0, latestAnchor.members + rawDelta);

      // Uncertainty widens smoothly with sqrt(dt)
      const rateMargin =
        (Math.abs(recentRatePerMs) * 0.32 + slopeVolatilityPerMs * 0.75) *
        effectiveHorizon *
        Math.sqrt(Math.max(0.05, s));
      const baseFloorMargin =
        latestAnchor.members *
        (fitAnchors.length === 1 ? 0.025 : 0.01) *
        Math.sqrt(dt / (30 * DAY_MS));
      const halfBand = Math.min(maxAllowedDelta * 0.65, Math.max(rateMargin, baseFloorMargin));

      forecastCurve.push({
        t,
        members: Math.round(mid),
        low: Math.max(0, Math.round(mid - halfBand)),
        high: Math.round(mid + halfBand),
      });
    }

    forecastCurve[0] = {
      t: latestAnchor.t,
      members: latestAnchor.members,
      low: latestAnchor.members,
      high: latestAnchor.members,
    };

    const endPt = forecastCurve[forecastCurve.length - 1];
    predictedNowMembers = endPt.members;
    predictedNowLow = endPt.low;
    predictedNowHigh = endPt.high;
  }

  let minAll = minObs;
  let maxAll = maxObs;
  for (const pt of forecastCurve) {
    if (pt.low < minAll) minAll = pt.low;
    if (pt.high > maxAll) maxAll = pt.high;
  }

  let trendDirection: ChannelMembersSummary['trendDirection'] = 'stable';
  if (fitAnchors.length >= 2) {
    const threshold = Math.max(1, latestAnchor.members * 0.0005);
    if (netChange > threshold) trendDirection = 'growing';
    else if (netChange < -threshold) trendDirection = 'declining';
  }

  const domainStartMs = firstAnchor.t;
  const domainEndMs = hasForecast ? effectiveNowMs : latestAnchor.t;

  return {
    nowMs: effectiveNowMs,
    domainStartMs,
    domainEndMs: domainEndMs > domainStartMs ? domainEndMs : domainStartMs + 3_600_000,
    minObservedMembers: Number.isFinite(minObs) ? minObs : 0,
    maxObservedMembers: maxObs,
    minAllMembers: Number.isFinite(minAll) ? minAll : 0,
    maxAllMembers: maxAll,
    observedPoints,
    observedCurve,
    forecastCurve,
    summary: {
      observedCount: observedPoints.length,
      earliestMembers: firstAnchor.members,
      latestMembers: latestAnchor.members,
      netChange,
      netChangePercent,
      minMembers: Number.isFinite(minObs) ? minObs : null,
      maxMembers: maxObs,
      avgRatePerDay,
      recentRatePerDay,
      predictedNowMembers,
      predictedNowLow,
      predictedNowHigh,
      observedSpanMs,
      hasForecast,
      trendDirection,
      modelDescription,
    },
  };
}

export function sampleMembersTrajectoryAtTime(
  trajectory: ChannelMembersTrajectory,
  t: number
): {
  segment: 'observed' | 'forecast';
  members: number;
  low?: number;
  high?: number;
} | null {
  const { observedPoints, observedCurve, forecastCurve } = trajectory;
  if (observedPoints.length === 0) return null;

  const lastObsT = observedPoints[observedPoints.length - 1].mtimeMs;

  if (t > lastObsT && forecastCurve.length >= 2) {
    const pt = interpolatePredicted(forecastCurve, t);
    return { segment: 'forecast', ...pt };
  }

  if (observedCurve.length >= 2) {
    const members = interpolateObserved(observedCurve, t);
    return { segment: 'observed', members };
  }

  return { segment: 'observed', members: observedPoints[0].members };
}

function interpolateObserved(pts: MemberCurvePoint[], t: number): number {
  if (t <= pts[0].t) return pts[0].members;
  if (t >= pts[pts.length - 1].t) return pts[pts.length - 1].members;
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
  if (dt <= 0) return a.members;
  return Math.round(a.members + (b.members - a.members) * ((t - a.t) / dt));
}

function interpolatePredicted(
  pts: PredictedMemberPoint[],
  t: number
): { members: number; low: number; high: number } {
  if (t <= pts[0].t) {
    return { members: pts[0].members, low: pts[0].low, high: pts[0].high };
  }
  const last = pts[pts.length - 1];
  if (t >= last.t) {
    return { members: last.members, low: last.low, high: last.high };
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
  if (dt <= 0) return { members: a.members, low: a.low, high: a.high };
  const ratio = (t - a.t) / dt;
  return {
    members: Math.round(a.members + (b.members - a.members) * ratio),
    low: Math.round(a.low + (b.low - a.low) * ratio),
    high: Math.round(a.high + (b.high - a.high) * ratio),
  };
}
