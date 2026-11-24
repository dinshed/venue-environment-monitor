# Legacy five-minute predictive monitoring

> **Superseded for the data-centre rebuild.** This document describes the earlier five-minute venue demonstration. The active implementation now targets experimental one-hour temperature/RH forecasts and uses `ONE_HOUR_FORECAST_PLAN.md` for its data and validation constraints. Do not cite the five-minute results as evidence for the one-hour pilot.

The dashboard now separates live exceedances from five-minute forecasts. Fictional limits are reached at 25 C, 48% humidity and 156 MQ-135 raw units; equality counts as a current exceedance. They are not validated health, air-quality or venue safety limits.

## Learned model

Each sensor gets a supervised ridge regression predicting its change five minutes into the future. Input features: current value, five-minute slope, one-minute change, recent standard deviation, motion fraction and fraction of known motion samples. Motion is movement, not a headcount. The implementation is dependency-free JavaScript; no external AI service or data transfer is used.

Training uses only readings already received from the latest device (up to 1,500 readings and six hours). Synthetic sequences are used only in tests and a separate local preview. Valid feature windows need at least 16 samples over 4.5-5 minutes, without missing sensor values or upload gaps over 45 seconds. Labels are actual measurements at five minutes, with at most 20 seconds matching tolerance. Uploads under ten seconds apart are downsampled. At the normal 15-second upload interval, expect around 30 continuous minutes before evaluation is available; interruptions or missing sensors can delay this.

The most recent 12-40 labelled examples form a chronological holdout. Training labels must end before the holdout feature timestamps, so overlapping five-minute targets cannot leak into evaluation. Ridge regression is selected only if its holdout mean absolute error improves on an unchanged-value baseline by at least 5%. After selection, it is refitted using all available labelled examples. The baseline is used when the learned model does not improve recent error; that outcome is shown explicitly.

The error band uses the 90th percentile absolute holdout error, with minimum half-widths of 0.15 C, 0.5% humidity and 3 raw ADC units. It is an empirical error range, not a calibrated 90% confidence interval. Validation outcomes are temporally correlated, and recent validation error does not establish reliability in other venues or conditions. No prediction of the exact crossing time is made: the forecast is for the five-minute endpoint.

## Alert states

| State | Meaning |
| --- | --- |
| Above limit now | Latest valid measurement is at or above the selected fictional limit. |
| Forecast watch | Five-minute estimate is above the limit, but uncertainty or persistence checks have not cleared. |
| Predictive warning | Current measurement is below the limit, a selected learned model's entire error band is above it, and this has persisted across three distinct consecutive uploads. |
| No crossing predicted | Available five-minute forecasts do not exceed the limits; this is not a safety guarantee. |
| Learning | Not enough continuous labelled history for model evaluation. |
| Sensor unavailable/offline | Null sensor value or uploads over 45 seconds old; predictive warnings are paused. |

Counters advance on new upload timestamps, never on dashboard refresh. A gap over 45 seconds, missing sensor or cleared prediction resets the counter. Restarting the process resets persistence counters, but training can rebuild from stored readings. Overall status prioritises offline/current exceedances; every metric still displays its own forecast and alert state. The dashboard follows the most recently uploading device; this is currently a single-device prototype.

The existing firmware upload format is unchanged. Predictions do not yet control LEDs. No sensor reflash is needed for this dashboard update.

Render free storage remains temporary: if readings are lost on restart/deployment, the model must collect history again. Alerts are visual dashboard states; no email/SMS notification service is configured.

## Validation

Run `npm test`. Tests cover advance warning on a rising simulated series before the limit is crossed, three-upload persistence, refreshes not advancing warnings, purged chronological evaluation, baseline selection for flat conditions, inclusive threshold equality, current exceedances, missing sensors, outages and device isolation. Prospective validation tests cover target timing, device matching, duplicate prevention, null outcomes, expiry, baseline error and authenticated export. These are functional tests, not measured real-world forecast accuracy.

### Prospective validation view

Every authenticated sensor upload first matches any pending forecasts with its real observed values, then saves newly available forecasts. Forecasts are stored before future outcomes are known, not reconstructed from later data. Dashboard refreshes do not manufacture new forecasts. Each record contains the sensor, device, issue/target time, model method/version, prediction, unchanged-value baseline, error band, threshold and eventual outcome.

The first valid same-device sensor reading at/after the five-minute target is used, allowing at most 30 seconds of delay. A missing reading can be followed by a valid reading within that tolerance. Late/outage outcomes expire and do not contribute an error score. A record is matched at most once. Methods are reported separately so fallback baseline results are not presented as machine-learning improvements.

The Validation view reports matched, pending and expired counts, recent issue-time predictions versus eventual outcomes, and per-sensor/per-method mean absolute errors against the paired no-change baseline. Improvement is unavailable when baseline error is zero. Summaries use the latest 3,000 matched records; up to 30,000 forecast records are retained in SQLite. Positive/negative improvement describes only this observed sample. Overlapping forecasts and a single venue are not independent experiments or evidence of general safety reliability.

Use Export validation JSON to download all retained forecast records for the current device, including pending/expired records and model versions. This export is dashboard-authenticated and contains no device key or dashboard password. It is evidence for later analysis, not a full database backup or automatic restoration mechanism. It contains sensor observations, so share it only as appropriate for the project.

The current Render free database remains temporary. Both training history and validation records may be lost on restart/deployment. No paid persistent storage was provisioned. After publishing this update, avoid redeploying while collecting evidence. If history resets, allow around 30 minutes for model readiness and another five minutes for the first prospective outcomes. Keep the hotspot and USB bridge running throughout the collection session. LED behaviour is unchanged until forecast evidence is reviewed.

Method references: [ridge regression](https://scikit-learn.org/stable/modules/generated/sklearn.linear_model.Ridge.html) and [time-ordered validation with a gap](https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.TimeSeriesSplit.html). These describe the methods; this project does not depend on scikit-learn.

## Paired cards and colours

Each sensor shows separate Actual and Forecast (+5 min) cards side by side. For fresh data, both cards turn red when actual >= threshold, even while the forecast is learning. Otherwise, when a forecast is available and forecast <= 0.5 * actual, both cards are amber. Other available values are green. Missing/stale actual data makes both cards neutral; a missing/learning forecast stays neutral when the actual is below threshold.

These requested display colours are independent of learned predictive-warning labels. In particular, the amber rule means a forecast at most half the actual, not a forecast within 50% of the threshold, nor a 50% probability. Existing predictive warnings and forecast-watch labels remain available even when the paired card colour follows another display rule.

