// Experimental one-hour climate forecaster for the one-night coursework pilot.
// Forecasts never create environmental alarms; the current-condition policy is separate.
import { SENSOR_STALE_MS } from './environment.mjs';
export const HORIZON_MS = 60 * 60_000;
export const ISSUE_INTERVAL_MS = 60_000;
const HISTORY_MS = 24 * 60 * 60_000;
const MIN_WINDOW_MS = 55 * 60_000;
const LIVE_WINDOW_MS = 15 * 60_000;
const LIVE_MIN_POINTS = 3;
const LIVE_MIN_SPAN_MS = 2 * 60_000;
const LIVE_MAX_GAP_MS = 90_000;
const MIN_TRAINING = 8;
const MIN_HOLDOUT = 8;
const RANGES = {temperature: [-40, 80], humidity: [0, 100]};

const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const clamp = (value, key) => Math.min(RANGES[key][1], Math.max(RANGES[key][0], value));
const rmse = errors => Math.sqrt(mean(errors.map(error => error ** 2)));

function minuteAggregates(rows, key, cutoff = Infinity) {
  const bins = new Map();
  for (const row of rows) {
    if (row.time > cutoff) continue;
    const value = row[key];
    if (!Number.isFinite(row.time) || (value !== null && !Number.isFinite(value))) continue;
    const minute = Math.floor(row.time / 60_000) * 60_000;
    const bin = bins.get(minute) || [];
    if (Number.isFinite(value)) bin.push(value);
    bins.set(minute, bin);
  }
  if (!bins.size) return [];
  const times = [...bins.keys()].sort((a, b) => a - b);
  const aggregates = [];
  for (let time = times[0]; time <= times.at(-1); time += 60_000) {
    const values = bins.get(time) || [];
    aggregates.push({time, value: mean(values), count: values.length});
  }
  return aggregates;
}

function valueNear(aggregates, targetTime, toleranceMs = 90_000) {
  let best = null;
  for (const row of aggregates) {
    if (row.time > targetTime) break;
    if (row.value !== null && targetTime - row.time <= toleranceMs) best = row;
  }
  return best;
}

function featuresAt(aggregates, time) {
  const window = aggregates.filter(row => row.time <= time && row.time >= time - 60 * 60_000);
  const valid = window.filter(row => Number.isFinite(row.value));
  const current = valueNear(aggregates, time, 90_000);
  const lag15 = valueNear(aggregates, time - 15 * 60_000, 90_000);
  const lag60 = valueNear(aggregates, time - 60 * 60_000, 90_000);
  if (!current || !lag15 || !lag60 || time - (valid[0]?.time ?? 0) < MIN_WINDOW_MS) return null;
  if (valid.some((row, index) => index > 0 && row.time - valid[index - 1].time > 90_000)) return null;
  const average = mean(valid.map(row => row.value));
  const times = valid.map(row => (row.time - time) / 60_000);
  const timeMean = mean(times);
  const denominator = times.reduce((sum, value) => sum + (value - timeMean) ** 2, 0);
  const slope = denominator ? times.reduce((sum, value, index) =>
    sum + (value - timeMean) * (valid[index].value - average), 0) / denominator : 0;
  const deviation = Math.sqrt(mean(valid.map(row => (row.value - average) ** 2)) || 0);
  return {
    current: current.value,
    x: [current.value, current.value - lag15.value, current.value - lag60.value, slope, deviation],
  };
}

function liveTrendAt(aggregates, time) {
  const window = aggregates.filter(row => row.time <= time && row.time >= time - LIVE_WINDOW_MS &&
    Number.isFinite(row.value));
  if (window.length < LIVE_MIN_POINTS) return null;
  let start = window.length - 1;
  while (start > 0 && window[start].time - window[start - 1].time <= LIVE_MAX_GAP_MS) start--;
  const recent = window.slice(start);
  if (recent.length < LIVE_MIN_POINTS || recent.at(-1).time - recent[0].time < LIVE_MIN_SPAN_MS) return null;
  const times = recent.map(row => (row.time - recent.at(-1).time) / 60_000);
  const values = recent.map(row => row.value);
  const timeMean = mean(times);
  const valueMean = mean(values);
  const denominator = times.reduce((sum, value) => sum + (value - timeMean) ** 2, 0);
  if (!denominator) return null;
  const slopePerMinute = times.reduce((sum, value, index) =>
    sum + (value - timeMean) * (values[index] - valueMean), 0) / denominator;
  return {current: values.at(-1), slopePerMinute};
}

function liveTrendResult(current, trend, key, details = {}) {
  if (!trend) return null;
  return {
    state: 'ready', validationState: 'experimental', model: 'live_linear_trend',
    estimate: clamp(trend.current + trend.slopePerMinute * 60, key),
    baselineEstimate: current,
    trainingCount: 0,
    holdoutCount: details.holdoutCount || 0,
    reason: 'Live 15-minute sensor trend projected 60 minutes ahead; compare against the persistence baseline as new readings arrive.',
    ...details,
  };
}

function issueRows(rows) {
  const issues = [];
  let previousSlot = null;
  for (const row of rows) {
    const slot = Math.floor(row.time / ISSUE_INTERVAL_MS);
    if (slot !== previousSlot) issues.push(row);
    previousSlot = slot;
  }
  return issues;
}

function matchedTarget(rows, index, key, targetTime) {
  for (let i = index + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.time < targetTime) continue;
    if (row.time - targetTime > 30_000 || !Number.isFinite(row[key])) return null;
    for (let j = index + 1; j <= i; j++) {
      if (rows[j].time - rows[j - 1].time > 45_000 || !Number.isFinite(rows[j][key])) return null;
    }
    return row;
  }
  return null;
}

function fit(examples) {
  const dimension = examples[0].x.length;
  const centers = Array.from({length: dimension}, (_, j) => mean(examples.map(row => row.x[j])));
  const scales = centers.map((center, j) => Math.sqrt(mean(examples.map(row => (row.x[j] - center) ** 2)) || 1));
  const transform = x => [1, ...x.map((value, j) => (value - centers[j]) / scales[j])];
  const size = dimension + 1;
  const matrix = Array.from({length: size}, () => Array(size + 1).fill(0));
  for (const example of examples) {
    const x = transform(example.x);
    for (let j = 0; j < size; j++) {
      matrix[j][size] += x[j] * example.y;
      for (let k = 0; k < size; k++) matrix[j][k] += x[j] * x[k];
    }
  }
  for (let j = 1; j < size; j++) matrix[j][j] += 1;
  for (let j = 0; j < size; j++) {
    let pivot = j;
    for (let k = j + 1; k < size; k++) if (Math.abs(matrix[k][j]) > Math.abs(matrix[pivot][j])) pivot = k;
    [matrix[j], matrix[pivot]] = [matrix[pivot], matrix[j]];
    if (Math.abs(matrix[j][j]) < 1e-12) throw Error('Singular regression');
    const divisor = matrix[j][j];
    for (let k = j; k <= size; k++) matrix[j][k] /= divisor;
    for (let r = 0; r < size; r++) if (r !== j) {
      const factor = matrix[r][j];
      for (let k = j; k <= size; k++) matrix[r][k] -= factor * matrix[j][k];
    }
  }
  const weights = matrix.map(row => row[size]);
  return x => transform(x).reduce((sum, value, j) => sum + value * weights[j], 0);
}

function forecastMetric(rows, key, issueAt) {
  const currentAggregates = minuteAggregates(rows, key, issueAt);
  const currentFeatures = featuresAt(currentAggregates, issueAt);
  const liveTrend = liveTrendAt(currentAggregates, issueAt);
  const currentRaw = [...rows].reverse().find(row => Number.isFinite(row[key]));
  if (!currentRaw) return {state: 'missing', validationState: 'insufficient_data', estimate: null, baselineEstimate: null};
  const persistence = currentRaw[key];
  if (!currentFeatures) return liveTrendResult(persistence, liveTrend, key) || {
    state: 'ready', validationState: 'learning', model: 'persistence_baseline',
    estimate: persistence, baselineEstimate: persistence, reason: 'Collecting enough continuous recent samples for a live trend; using persistence meanwhile.',
    trainingCount: 0, holdoutCount: 0,
  };

  const examples = [];
  const issues = issueRows(rows);
  for (const issue of issues) {
    if (issue.time >= rows.at(-1).time - HORIZON_MS) continue;
    const x = featuresAt(minuteAggregates(rows, key, issue.time), issue.time);
    if (!x) continue;
    const index = rows.indexOf(issue);
    const target = matchedTarget(rows, index, key, issue.time + HORIZON_MS);
    if (target) examples.push({x: x.x, current: x.current, y: target[key] - x.current,
      at: issue.time, targetAt: target.time});
  }

  const holdoutCount = Math.max(MIN_HOLDOUT, Math.ceil(examples.length * 0.25));
  const holdout = examples.slice(-holdoutCount);
  const train = holdout.length ? examples.filter(example => example.targetAt < holdout[0].at) : [];
  const base = {
    state: 'ready', validationState: 'learning', model: 'persistence_baseline',
    estimate: persistence, baselineEstimate: persistence, trainingCount: train.length,
    holdoutCount: holdout.length, holdoutMinimum: MIN_HOLDOUT,
  };
  if (train.length < MIN_TRAINING || holdout.length < MIN_HOLDOUT) {
    return liveTrendResult(persistence, liveTrend, key, {trainingCount: train.length, holdoutCount: holdout.length,
      reason: 'Live trend estimate shown while the chronological holdout is still learning.'}) ||
      {...base, reason: 'Not enough one-night examples for a chronological holdout; showing persistence baseline.'};
  }

  const candidate = fit(train);
  const candidateErrors = holdout.map(example => Math.abs(clamp(example.current + candidate(example.x), key) - (example.current + example.y)));
  const baselineErrors = holdout.map(example => Math.abs(example.y));
  const candidateMae = mean(candidateErrors), baselineMae = mean(baselineErrors);
  const candidateRmse = rmse(candidateErrors), baselineRmse = rmse(baselineErrors);
  const improved = candidateMae < baselineMae && candidateRmse <= baselineRmse;
  if (!improved) {
    return liveTrendResult(persistence, liveTrend, key, {trainingCount: train.length, holdoutCount: holdout.length,
      holdoutMinimum: MIN_HOLDOUT, candidateMae, baselineMae, candidateRmse, baselineRmse,
      reason: 'Live trend estimate shown; the trained candidate has not beaten persistence on the holdout.'}) ||
      {...base, candidateMae, baselineMae, candidateRmse, baselineRmse,
        reason: 'Trend model did not beat persistence on this one-night holdout; showing the persistence baseline.'};
  }
  const model = improved ? fit(examples) : null;
  const estimate = clamp(currentFeatures.current + model(currentFeatures.x), key);
  const selectedErrors = candidateErrors;
  const bias = mean(holdout.map((example, index) =>
    clamp(example.current + candidate(example.x), key) - (example.current + example.y)));
  const sorted = selectedErrors.slice().sort((a, b) => a - b);
  const p90 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.9) - 1)];
  return {
    state: 'ready', validationState: 'experimental',
    model: 'ridge_trend',
    estimate, baselineEstimate: persistence,
    lower: clamp(estimate - p90, key), upper: clamp(estimate + p90, key),
    mae: improved ? candidateMae : baselineMae,
    rmse: improved ? candidateRmse : baselineRmse,
    bias, p90AbsoluteError: p90,
    candidateMae, baselineMae, candidateRmse, baselineRmse,
    trainingCount: train.length, holdoutCount: holdout.length,
    holdoutStart: new Date(holdout[0].at).toISOString(),
    holdoutEnd: new Date(holdout.at(-1).targetAt).toISOString(),
    reason: 'Trend model beat persistence on this chronological one-night holdout; result remains experimental.',
  };
}

export class ForecastEngine {
  constructor() { this.states = new Map(); }

  assess(input, now = Date.now()) {
    const latest = input.at(-1);
    if (!latest) return {status: 'no_data', metrics: {}, horizonMinutes: 60,
      issueIntervalMinutes: ISSUE_INTERVAL_MS / 60_000};
    const latestTime = Date.parse(latest.receivedAt);
    const rows = input.map(row => ({...row, time: Date.parse(row.receivedAt)}))
      .filter(row => row.deviceId === latest.deviceId && Number.isFinite(row.time) &&
        row.time <= now && row.time >= now - HISTORY_MS)
      .sort((a, b) => a.time - b.time);
    const stale = !Number.isFinite(latestTime) || now - latestTime > SENSOR_STALE_MS;
    const slot = Math.floor(latestTime / ISSUE_INTERVAL_MS);
    const metrics = {};
    for (const key of Object.keys(RANGES)) {
      const stateKey = `${latest.deviceId}:${key}`;
      const previous = this.states.get(stateKey);
      let forecast;
      if (stale) forecast = {state: 'offline', validationState: 'unavailable', estimate: null, baselineEstimate: null,
        reason: 'Sensor uploads are stale.'};
      else if (!Number.isFinite(latest[key])) forecast = {state: 'missing', validationState: 'unavailable',
        estimate: null, baselineEstimate: null, reason: 'Current sensor value is unavailable.'};
      else if (previous?.slot === slot) forecast = previous.forecast;
      else forecast = {...forecastMetric(rows, key, latestTime),
        issuedAt: latest.receivedAt,
        forecastFor: new Date(latestTime + HORIZON_MS).toISOString()};
      metrics[key] = {current: Number.isFinite(latest[key]) ? latest[key] : null,
        status: stale ? 'offline' : Number.isFinite(latest[key]) ? 'experimental' : 'missing',
        forecast};
      if (!stale && Number.isFinite(latest[key])) this.states.set(stateKey, {slot, forecast});
    }
    const activeForecast = Object.values(metrics).map(metric => metric.forecast).find(forecast => forecast.issuedAt);
    return {
      status: stale ? 'offline' : 'experimental',
      deviceId: latest.deviceId,
      asOf: latest.receivedAt,
      issuedAt: stale ? null : activeForecast?.issuedAt || null,
      horizonMinutes: 60,
      issueIntervalMinutes: ISSUE_INTERVAL_MS / 60_000,
      forecastFor: stale ? null : activeForecast?.forecastFor || null,
      metrics,
      note: 'One-night project pilot only. Experimental estimates are not operational warnings or safety predictions.',
    };
  }
}

export {forecastMetric};

