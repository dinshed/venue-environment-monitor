import { ENVIRONMENT_RULES, assessEnvironment } from './environment.mjs';
import { evaluateEnvironmentalAlerts, MQ135_RAW_HIGH_LIMIT } from './environment-alerts.mjs';

const WARNING_MARGIN = Object.freeze({ temperatureC: 1, relativeHumidityPct: 5, mqRaw: 60 });

function nearBoundary(value, low, high, margin) {
  return (Number.isFinite(low) && value <= low + margin) ||
    (Number.isFinite(high) && value >= high - margin);
}

export function decideActuator(reading, { now = Date.now(), forecast = null } = {}) {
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
  const warnings = [];
  const predicted = (key) => {
    const metric = forecast?.metrics?.[key];
    return metric?.forecast?.state === 'offline' || metric?.forecast?.state === 'missing'
      ? null : Number.isFinite(metric?.forecast?.estimate) ? metric.forecast.estimate : null;
  };
  const predictedTemperature = predicted('temperature');
  const predictedHumidity = predicted('humidity');
  if (predictedTemperature !== null && nearBoundary(predictedTemperature, t.low, t.high, WARNING_MARGIN.temperatureC)) {
    const low = predictedTemperature <= t.low + WARNING_MARGIN.temperatureC;
    warnings.push({
      parameter: 'Temperature', source: 'prediction', value: predictedTemperature,
      threshold: low ? t.low : t.high, direction: low ? 'lower' : 'upper', unit: t.unit,
      recommendation: low
        ? 'Check the HVAC heating and room setpoint. Confirm the sensor is measuring the intended equipment-inlet area, then recheck the temperature.'
        : 'Check cooling and airflow. Turn on or adjust the AC, then recheck the temperature.',
    });
  } else if (predictedTemperature === null && nearBoundary(temperature, t.low, t.high, WARNING_MARGIN.temperatureC)) {
    const low = temperature <= t.low + WARNING_MARGIN.temperatureC;
    warnings.push({
      parameter: 'Temperature', source: 'current reading', value: temperature,
      threshold: low ? t.low : t.high, direction: low ? 'lower' : 'upper', unit: t.unit,
      recommendation: low
        ? 'Check the HVAC heating and room setpoint. Confirm the sensor is measuring the intended equipment-inlet area, then recheck the temperature.'
        : 'Check cooling and airflow. Turn on or adjust the AC, then recheck the temperature.',
    });
  }
  if (predictedHumidity !== null && nearBoundary(predictedHumidity, null, h.high, WARNING_MARGIN.relativeHumidityPct)) {
    warnings.push({
      parameter: 'Relative humidity', source: 'prediction', value: predictedHumidity,
      threshold: h.high, direction: 'upper', unit: h.unit,
      recommendation: 'Prepare to turn on the dehumidifier. Check airflow and condensate drainage, then recheck relative humidity.',
    });
  } else if (predictedHumidity === null && nearBoundary(humidity, null, h.high, WARNING_MARGIN.relativeHumidityPct)) {
    warnings.push({
      parameter: 'Relative humidity', source: 'current reading', value: humidity,
      threshold: h.high, direction: 'upper', unit: h.unit,
      recommendation: 'Prepare to turn on the dehumidifier. Check airflow and condensate drainage, then recheck relative humidity.',
    });
  }
  if (nearBoundary(mqRaw, null, MQ135_RAW_HIGH_LIMIT, WARNING_MARGIN.mqRaw)) warnings.push({
    parameter: 'MQ-135 raw response', source: 'current reading', value: mqRaw,
    threshold: MQ135_RAW_HIGH_LIMIT, direction: 'upper', unit: 'ADC count',
    recommendation: 'Increase ventilation and inspect for a possible source. Verify the sensor response; this raw count is experimental and is not a calibrated gas concentration.',
  });
  if (warnings.length) return { state: 'amber', label: 'Warning', reason: 'approaching_environmental_limit', alerts: [], warnings };
  return { state: 'green', label: 'All monitored conditions normal', reason: 'within_environmental_profile', alerts: [] };
}

