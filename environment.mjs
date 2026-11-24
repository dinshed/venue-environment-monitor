// Provisional single-zone environmental policy for the current prototype.
// Verify the selected ASHRAE reference, sensor position, and project limits before operational use.
export const ZONE = Object.freeze({
  zoneId: 'dc-zone-01',
  name: 'Data Centre - Zone 01',
  profileId: 'ASHRAE-A1-A4-provisional',
  profileVersion: '1.0-provisional',
  sensorLocation: 'Unverified: confirm whether the DHT22 represents equipment-inlet conditions',
});

// Device posts to ThingSpeak every 15 seconds; 45 seconds allows three intervals.
export const SENSOR_STALE_MS = 45_000;

export const ENVIRONMENT_RULES = Object.freeze({
  temperatureC: Object.freeze({ low: 18, high: 27, unit: '\u00B0C', label: 'Equipment-inlet temperature' }),
  dewPointC: Object.freeze({ low: -9, high: 15, unit: '�C', label: 'Calculated dew point' }),
  relativeHumidityPct: Object.freeze({ high: 50, unit: '%', label: 'Relative humidity cap' }),
  mq135Raw: Object.freeze({ high: Number(process.env.MQ135_RAW_HIGH_LIMIT) || 600, unit: 'ADC count', label: 'MQ-135 raw response' }),
});

const magnusA = 17.62;
const magnusB = 243.12;

export function calculateDewPointC(temperatureC, relativeHumidityPct) {
  if (!Number.isFinite(temperatureC) || !Number.isFinite(relativeHumidityPct) ||
      relativeHumidityPct <= 0 || relativeHumidityPct > 100) return null;
  const gamma = Math.log(relativeHumidityPct / 100) +
    (magnusA * temperatureC) / (magnusB + temperatureC);
  const dewPoint = (magnusB * gamma) / (magnusA - gamma);
  return Number.isFinite(dewPoint) ? dewPoint : null;
}

function rangedMetric(value, rule, { lower = true, upper = true } = {}) {
  if (!Number.isFinite(value)) return { value: null, unit: rule.unit, status: 'missing' };
  const below = lower && value < rule.low;
  const above = upper && value > rule.high;
  return {
    value,
    unit: rule.unit,
    status: below ? 'below_range' : above ? 'above_range' : 'within_range',
    ...(lower ? { low: rule.low } : {}),
    ...(upper ? { high: rule.high } : {}),
  };
}

export function assessEnvironment(reading, now = Date.now()) {
  if (!reading) {
    return { zone: ZONE, profile: { id: ZONE.profileId, version: ZONE.profileVersion },
      status: 'no_data', asOf: null, metrics: {} };
  }

  const receivedAt = Date.parse(reading.receivedAt);
  const ageMs = Number.isFinite(receivedAt) ? Math.max(0, now - receivedAt) : Infinity;
  const stale = ageMs > SENSOR_STALE_MS;
  const temperature = Number.isFinite(reading.temperature) ? reading.temperature : null;
  const humidity = Number.isFinite(reading.humidity) ? reading.humidity : null;
  const dewPoint = calculateDewPointC(temperature, humidity);
  const metrics = {
    temperatureC: rangedMetric(temperature, ENVIRONMENT_RULES.temperatureC),
    relativeHumidityPct: rangedMetric(humidity, {
      ...ENVIRONMENT_RULES.relativeHumidityPct,
      low: 0,
    }, { lower: false, upper: true }),
    dewPointC: rangedMetric(dewPoint, ENVIRONMENT_RULES.dewPointC),
    mq135Raw: rangedMetric(Number.isFinite(reading.mqRaw) ? reading.mqRaw : null, {
      low: 0, high: ENVIRONMENT_RULES.mq135Raw.high, unit: ENVIRONMENT_RULES.mq135Raw.unit,
    }, { lower: false, upper: true }),
  };

  if (stale) {
    for (const metric of Object.values(metrics)) metric.status = metric.value === null ? 'missing' : 'stale';
  }
  const controlMetrics = [metrics.temperatureC, metrics.relativeHumidityPct, metrics.mq135Raw];
  const status = stale ? 'stale' :
    controlMetrics.some(metric => ['below_range', 'above_range'].includes(metric.status)) ? 'current_alert' :
      controlMetrics.every(metric => metric.status === 'missing') ? 'missing' :
        controlMetrics.some(metric => metric.status === 'missing') ? 'incomplete' : 'normal';

  return {
    zone: ZONE,
    profile: { id: ZONE.profileId, version: ZONE.profileVersion },
    status,
    asOf: reading.receivedAt,
    ageSeconds: Number.isFinite(ageMs) ? Math.floor(ageMs / 1000) : null,
    metrics,
    rules: ENVIRONMENT_RULES,
    note: 'Temperature, relative humidity and experimental MQ-135 raw response are actuator inputs. Dew point is informational only. The MQ-135 count limit is a provisional project trigger, not a calibrated concentration.',
  };
}

