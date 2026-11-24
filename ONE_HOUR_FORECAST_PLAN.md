# One-Hour Temperature and Humidity Forecast Plan

**Status:** Revised for the module project’s one-night data window  
**Purpose:** Build a one-hour-ahead forecast demonstration using the existing sensors and cloud pipeline.  
**Variables:** Temperature (°C) and relative humidity (%) from the DHT22.  
**Scope:** One device / one zone; no hardware changes.

## 1. Project constraint and interpretation

The project can use one night of collection instead of a multi-week dataset. That is enough to build and demonstrate a 60-minute forecasting workflow, create a time-ordered holdout, and compare candidate forecasts with a persistence baseline. It is not enough to establish dependable performance across different days, seasons, operating conditions, or data-centre workloads. The dashboard and report must call the result an **experimental one-night pilot**, not a production-ready NOC predictor.

The current device reports about every 15 seconds. Use server receipt time because the firmware payload has no sensor timestamp. A forecast target is exactly `issuedAt + 60 minutes`; display both times so the horizon is clear.

## 2. One-night collection protocol

- Collect continuously for one night, aiming for **at least 8 hours**. Keep the NodeMCU powered and uploading, Wi-Fi/hotspot available, and the Uno-to-NodeMCU serial bridge running so the full current sensor payload is observed.
- Preserve raw readings and also build one-minute aggregates for temperature and RH. Each aggregate should include mean, minimum, maximum, valid-sample count, and a missing/stale flag.
- Record cloud receipt timestamps and gaps. Do not interpolate over outages or treat null sensor values as zero.
- Keep any existing valid project readings if they are available and can be identified by device and time. Do not mix synthetic test/preview data with real sensor readings.
- Confirm before the collection run that the chosen database will retain the night’s data. Render free storage may reset, so export the real CSV before redeploying or restarting the service.

At 15-second uploads, an 8-hour night produces about 1,920 raw samples, or about 480 one-minute aggregates, per DHT22 variable. Only readings at least one hour before the end of the night can have a matched +60-minute outcome.

## 3. Forecast and comparison methods

The module demonstration should include a paired **persistence baseline**: predict that the next-hour value equals the latest valid reading. This provides a simple reference for whether a trend model adds value.

The first candidate should be a small, dependency-free trend model using only past temperature or RH data available at issue time: current value, 15- and 60-minute changes, the 60-minute trend, and 60-minute variability. Fit temperature and RH separately. A one-night sample cannot reliably establish a daily time-of-day pattern, so do not add that feature in this first version. Do not use PIR or MQ-135 as climate-model features in this first version.

Refresh forecasts every minute so the dashboard responds to new sensor data. The live estimate uses minute-averaged readings from a recent 15-minute window when at least three consecutive minute bins spanning two minutes are available; it extrapolates a linear trend to +60 minutes. Otherwise show the persistence baseline with the reason. Keep the supervised one-night trend model separate: use it only after enough chronological training and holdout examples exist and it beats persistence. Do not shuffle samples. Purge training examples whose one-hour target overlaps the holdout start. Save each validation forecast before its target observation arrives.

If a learned trend model does not improve on persistence, still show the one-hour persistence forecast as a baseline, label the learned result as not improved, and report the comparison honestly.

## 4. One-night evidence and acceptance for the coursework prototype

This is an **exploratory project gate**, not a safety or operational acceptance standard:

1. The software emits temperature and RH estimates with a 60-minute target time and records the issue time, model/baseline, and validation status.
2. The holdout is chronological and contains at least **8 matched +60-minute outcomes per variable**. With one-minute updates, forecasts overlap heavily and the outcomes are strongly correlated. If fewer than 8 are available, show results as insufficient evidence and include all available pairs.
3. Report MAE, RMSE, signed bias, and sample count for each variable, paired against persistence on the same target times. Also show a plot/table of forecast versus actual values and list unmatched targets.
4. Describe whether the trend model beat persistence on this night. Do not require an arbitrary improvement percentage for the module demonstration; a model that loses to persistence is a valid result if the limitation is reported.
5. Keep the forecast marked **experimental** regardless of the one-night result. Do not enable a predictive environmental alarm from this evidence.

The 8-outcome minimum is only a coursework demonstration floor. One-minute forecasts have heavily overlapping target paths and are highly correlated; eight outcomes must not be presented as eight independent experiments or as evidence of general reliability.

## 5. What the one-night forecast may and may not claim

It may claim that the prototype generated one-hour-ahead estimates and evaluated them against later readings from the same night and zone. It may state the observed error metrics and comparison with persistence.

It may not claim dependable one-hour warning, guaranteed reaction time, data-centre-wide validity, seasonal generalization, or an ASHRAE-certified prediction. Current measured environmental rule status remains separate from forecast output. No future warning should be generated until a longer evaluation supports a separately agreed warning policy.

## 6. Implementation sequence

1. Preserve the one-night collection requirements and make sure forecast history can access at least the full night plus one-hour outcomes.
2. Replace the five-minute horizon with a 60-minute horizon for temperature and RH only; remove MQ-135 from predictive thresholds.
3. Add the one-night time-ordered holdout and the persistence comparison; save forecast records before target observations arrive.
4. Show one-hour estimates, target timestamps, status `experimental`, sample counts, and validation metrics in the dashboard.
5. Export the real-night dataset and evaluation output for the coursework report before any redeployment that could erase temporary storage.

**Not implemented by this document:** It does not change source code, collect readings, or claim any model performance. No training values or results have been invented.

## Current code status

The experimental one-hour path is now implemented locally in `forecast.mjs` and `one-hour-validation.mjs`. The server stores prospective forecasts and matched outcomes; the dashboard displays +60-minute estimates and pilot metrics. This code has not been deployed or tested, and no real one-night dataset has been collected, so the displayed evidence remains empty until the sensor runs through a collection session.
