// Colour is a presentation rule, separate from the predictive model's alert state.
export function cardState(metric, offline=false) {
  if(offline || !Number.isFinite(metric.current))return {actual:'neutral',forecast:'neutral',label:'Data unavailable'};
  if(metric.current>=metric.threshold)return {actual:'red',forecast:'red',label:'At or above threshold'};
  const ready=metric.forecast?.state==='ready' && Number.isFinite(metric.forecast.estimate);
  if(!ready)return {actual:'green',forecast:'neutral',label:'Below threshold; forecast learning'};
  if(metric.forecast.estimate<=metric.current*.5)return {actual:'amber',forecast:'amber',label:'Forecast is 50% or less of actual'};
  return {actual:'green',forecast:'green',label:'Within the card colour rules'};
}
