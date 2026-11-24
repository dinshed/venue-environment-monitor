import { ENVIRONMENT_RULES, assessEnvironment } from './environment.mjs';

// Red uses the agreed provisional environmental profile. MQ-135 stays observational.
const WARNING_MARGIN = Object.freeze({ temperatureC: 1, dewPointC: 1, relativeHumidityPct: 5 });
const RECOVERY_MARGIN = Object.freeze({ temperatureC: 0.5, dewPointC: 0.5, relativeHumidityPct: 1 });

function metricValue(environment, key) {
  const value = environment?.metrics?.[key]?.value;
  return Number.isFinite(value) ? value : null;
}

function nearBoundary(value, low, high, margin) {
  return (Number.isFinite(low) && value <= low + margin) ||
    (Number.isFinite(high) && value >= high - margin);
}

function safelyRecovered(environment) {
  const temperature = metricValue(environment, 'temperatureC');
  const dewPoint = metricValue(environment, 'dewPointC');
  const humidity = metricValue(environment, 'relativeHumidityPct');
  const t = ENVIRONMENT_RULES.temperatureC;
  const d = ENVIRONMENT_RULES.dewPointC;
  const h = ENVIRONMENT_RULES.relativeHumidityPct;
  return environment?.status === 'normal' && temperature !== null && dewPoint !== null && humidity !== null &&
    temperature >= t.low + RECOVERY_MARGIN.temperatureC && temperature <= t.high - RECOVERY_MARGIN.temperatureC &&
    dewPoint >= d.low + RECOVERY_MARGIN.dewPointC && dewPoint <= d.high - RECOVERY_MARGIN.dewPointC &&
    humidity <= h.high - RECOVERY_MARGIN.relativeHumidityPct;
}

function outsideCurrentLimits(environment) {
  const temperature = metricValue(environment, 'temperatureC');
  const dewPoint = metricValue(environment, 'dewPointC');
  const humidity = metricValue(environment, 'relativeHumidityPct');
  const t = ENVIRONMENT_RULES.temperatureC;
  const d = ENVIRONMENT_RULES.dewPointC;
  const h = ENVIRONMENT_RULES.relativeHumidityPct;
  return (temperature !== null && (temperature < t.low || temperature > t.high)) ||
    (dewPoint !== null && (dewPoint < d.low || dewPoint > d.high)) ||
    (humidity !== null && humidity > h.high);
}

export function decideActuator(reading, { unreviewedMotion = false, now = Date.now(), redLatched = false } = {}) {
  const environment = assessEnvironment(reading, now);
  let latch = Boolean(redLatched);
  if (environment.status === 'current_alert' || outsideCurrentLimits(environment)) latch = true;
  else if (latch && safelyRecovered(environment)) latch = false;

  if (latch) return { state: 'red', label: 'Environmental limit crossed', reason: 'environmental_threshold', redLatched: true };
  if (!reading) return { state: 'amber_blink', label: 'Review required', reason: 'no_sensor_data', redLatched: false };
  if (['incomplete', 'missing', 'no_data'].includes(environment.status) ||
      reading.temperature === null || reading.humidity === null ||
      reading.mqRaw === null || reading.motion === null) {
    return { state: 'amber_blink', label: 'Review required', reason: 'sensor_data_incomplete', redLatched: false };
  }
  if (unreviewedMotion) return { state: 'amber_blink', label: 'Review required', reason: 'unreviewed_motion', redLatched: false };
  if (environment.status === 'stale') return { state: 'amber', label: 'Warning', reason: 'sensor_data_stale', redLatched: false };

  const temperature = metricValue(environment, 'temperatureC');
  const dewPoint = metricValue(environment, 'dewPointC');
  const humidity = metricValue(environment, 'relativeHumidityPct');
  const t = ENVIRONMENT_RULES.temperatureC;
  const d = ENVIRONMENT_RULES.dewPointC;
  const h = ENVIRONMENT_RULES.relativeHumidityPct;
  const approachingLimit =
    nearBoundary(temperature, t.low, t.high, WARNING_MARGIN.temperatureC) ||
    nearBoundary(dewPoint, d.low, d.high, WARNING_MARGIN.dewPointC) ||
    nearBoundary(humidity, null, h.high, WARNING_MARGIN.relativeHumidityPct);
  if (approachingLimit) return { state: 'amber', label: 'Warning', reason: 'approaching_environmental_limit', redLatched: false };
  return { state: 'green', label: 'All monitored conditions normal', reason: 'within_environmental_profile', redLatched: false };
}

