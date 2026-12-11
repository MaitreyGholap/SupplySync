from datetime import date

from fastapi import FastAPI
from pydantic import BaseModel, Field

from app.forecast import MODEL_NAME, forecast_series

app = FastAPI(title="SupplySync Forecasting Service", version="1.0.0")


class Point(BaseModel):
    date: date
    units: float = Field(ge=0)


class Series(BaseModel):
    product_id: str = Field(min_length=1)
    history: list[Point]


class ForecastRequest(BaseModel):
    horizon_days: int = Field(default=90, ge=1, le=365)
    backtest_days: int = Field(default=90, ge=7, le=365)
    series: list[Series] = Field(min_length=1)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/forecast")
def forecast(req: ForecastRequest):
    series = [
        {"product_id": s.product_id, "history": [{"date": p.date.isoformat(), "units": p.units} for p in s.history]}
        for s in req.series
    ]
    return {"model": MODEL_NAME, "results": forecast_series(series, req.horizon_days, req.backtest_days)}
