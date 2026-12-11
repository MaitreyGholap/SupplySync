from datetime import date, timedelta

import numpy as np
from fastapi.testclient import TestClient

from app.forecast import forecast_series
from app.main import app


def seasonal_series(product_id: str, days: int = 730, base: float = 20.0, seed: int = 0) -> dict:
    rng = np.random.default_rng(seed)
    start = date(2024, 12, 12)
    weekday = [1.1, 1.1, 1.1, 1.1, 1.05, 0.85, 0.4]  # Mon..Sun
    history = []
    for i in range(days):
        d = start + timedelta(days=i)
        yearly = 1 + 0.3 * np.sin(2 * np.pi * d.timetuple().tm_yday / 365.25)
        trend = 1 + 0.15 * i / 365
        history.append({"date": d.isoformat(), "units": float(rng.poisson(base * weekday[d.weekday()] * yearly * trend))})
    return {"product_id": product_id, "history": history}


def test_beats_seasonal_naive_on_seasonal_data():
    series = [seasonal_series("a", seed=1), seasonal_series("b", base=8, seed=2)]
    results = forecast_series(series, horizon_days=90, backtest_days=90)
    for r in results:
        assert r["model"] == "hist-gradient-boosting"
        assert r["metrics"]["mae"] < r["metrics"]["baseline_mae"]
        assert len(r["backtest"]) == 90


def test_predictions_are_non_negative():
    results = forecast_series([seasonal_series("a", base=1, seed=3)], horizon_days=60, backtest_days=60)
    assert all(p["predicted"] >= 0 for p in results[0]["horizon"])
    assert all(p["predicted"] >= 0 for p in results[0]["backtest"])


def test_horizon_has_requested_length_and_consecutive_dates():
    s = seasonal_series("a", seed=4)
    result = forecast_series([s], horizon_days=30, backtest_days=60)[0]
    dates = [date.fromisoformat(p["date"]) for p in result["horizon"]]
    assert len(dates) == 30
    assert dates[0] == date.fromisoformat(s["history"][-1]["date"]) + timedelta(days=1)
    assert all((b - a).days == 1 for a, b in zip(dates, dates[1:]))


def test_short_history_falls_back_without_error():
    s = seasonal_series("short", days=20, seed=5)
    result = forecast_series([s], horizon_days=90, backtest_days=90)[0]
    assert result["model"] == "fallback-weekday-mean"
    assert len(result["horizon"]) == 90
    assert result["backtest"] == []


def test_fills_missing_days_with_zero_demand():
    s = seasonal_series("gaps", seed=6)
    s["history"] = [p for i, p in enumerate(s["history"]) if i % 10 != 0]
    result = forecast_series([s], horizon_days=14, backtest_days=60)[0]
    assert len(result["horizon"]) == 14


def test_api_returns_forecasts_and_rejects_bad_payload():
    client = TestClient(app)
    assert client.get("/health").json() == {"status": "ok"}
    ok = client.post("/forecast", json={"horizon_days": 14, "backtest_days": 30, "series": [seasonal_series("a", days=200)]})
    assert ok.status_code == 200
    body = ok.json()
    assert body["results"][0]["product_id"] == "a"
    assert len(body["results"][0]["horizon"]) == 14
    bad = client.post("/forecast", json={"series": [{"product_id": "a", "history": [{"date": "nope", "units": 1}]}]})
    assert bad.status_code == 422
