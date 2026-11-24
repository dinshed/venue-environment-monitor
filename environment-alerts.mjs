import { ENVIRONMENT_RULES } from './environment.mjs';

// The MQ-135 is used as an experimental raw ADC signal. This limit is a
// project trigger for the prototype, not a calibrated concentration threshold.
export const MQ135_RAW_HIGH_LIMIT = ENVIRONMENT_RULES.mq135Raw.high;

export function evaluateEnvironmentalAlerts(reading) {
  const alerts = [];
  const evaluated = [];
  const temperature = reading?.temperature;
  const humidity = reading?.humidity;
  const mqRaw = reading?.mqRaw;

  if (Number.isFinite(temperature)) {
    evaluated.push('temperature');
    if (temperature < ENVIRONMENT_RULES.temperatureC.low) alerts.push({
      key: 'temperature_low', parameter: 'Temperature', value: temperature,
      threshold: ENVIRONMENT_RULES.temperatureC.low, direction: 'below', unit: '\u00B0C',
      recommendation: 'Check the HVAC heating and room setpoint. Confirm the sensor is measuring the intended equipment-inlet area, then recheck the temperature.'
    });
    if (temperature > ENVIRONMENT_RULES.temperatureC.high) alerts.push({
      key: 'temperature_high', parameter: 'Temperature', value: temperature,
      threshold: ENVIRONMENT_RULES.temperatureC.high, direction: 'above', unit: '\u00B0C',
      recommendation: 'Check cooling and airflow. Turn on or adjust the AC, then recheck the temperature.'
    });
  }

  if (Number.isFinite(humidity)) {
    evaluated.push('humidity');
    if (humidity > ENVIRONMENT_RULES.relativeHumidityPct.high) alerts.push({
      key: 'humidity_high', parameter: 'Relative humidity', value: humidity,
      threshold: ENVIRONMENT_RULES.relativeHumidityPct.high, direction: 'above', unit: '%',
      recommendation: 'Turn on the dehumidifier. Check that airflow and condensate drainage are clear, then recheck relative humidity.'
    });
  }

  if (Number.isFinite(mqRaw)) {
    evaluated.push('mqRaw');
    if (mqRaw > MQ135_RAW_HIGH_LIMIT) alerts.push({
      key: 'mq135_high', parameter: 'MQ-135 raw response', value: mqRaw,
      threshold: MQ135_RAW_HIGH_LIMIT, direction: 'above', unit: 'ADC count',
      recommendation: 'Increase ventilation and inspect for a possible source. Verify the sensor response; this raw count is experimental and is not a calibrated gas concentration.'
    });
  }

  return { alerts, evaluated };
}