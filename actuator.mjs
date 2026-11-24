import { ENVIRONMENT_RULES, assessEnvironment } from './environment.mjs';
import { evaluateEnvironmentalAlerts, MQ135_RAW_HIGH_LIMIT } from './environment-alerts.mjs';

const WARNING_MARGIN = Object.freeze({ temperatureC: 1, relativeHumidityPct: 5, mqRaw: 60 });

function nearBoundary(value, low, high, margin) {
  return (Number.isFinite(low) && value <= low + margin) ||
    (Number.isFinite(high) && value >= high - margin);
}

export function decideActuator(reading, { now = Date.now() } = {}) {
  const environment = assessEnvironment(reading, now);
  const { alerts } = evaluateEnvironmentalAlerts(reading);

  // Red follows only the three environmental inputs. It clears automatically
  // on a fresh reading as soon as every threshold violation is gone.
  if (alerts.length) return {
    state: 'red', label: 'Environmental threshold crossed', reason: 'environmental_threshold', alerts,
  };
  if (!reading) return { state: 'amber_blink', label: 'Review required', reason: 'no_sensor_data', alerts: [] };
  if (!Number.isFinite(reading.temperature) || !Number.isFinite(reading.humidity) || !Number.isFinite(reading.mqRaw)) {
    return { state: 'amber_blink', label: 'Review required', reason: 'sensor_data_incomplete', alerts: [] };
  }
  if (environment.status === 'stale') return { state: 'amber', label: 'Warning', reason: 'sensor_data_stale', alerts: [] };

  const temperature = reading.temperature;
  const humidity = reading.humidity;
  const mqRaw = reading.mqRaw;
  const t = ENVIRONMENT_RULES.temperatureC;
  const h = ENVIRONMENT_RULES.relativeHumidityPct;
  const approachingLimit =
    nearBoundary(temperature, t.low, t.high, WARNING_MARGIN.temperatureC) ||
    nearBoundary(humidity, null, h.high, WARNING_MARGIN.relativeHumidityPct) ||
    nearBoundary(mqRaw, null, MQ135_RAW_HIGH_LIMIT, WARNING_MARGIN.mqRaw);
  if (approachingLimit) return { state: 'amber', label: 'Warning', reason: 'approaching_environmental_limit', alerts: [] };
  return { state: 'green', label: 'All monitored conditions normal', reason: 'within_environmental_profile', alerts: [] };
}
