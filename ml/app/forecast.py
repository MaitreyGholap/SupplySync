"""Daily demand forecasting.

One global HistGradientBoostingRegressor (Poisson loss) learns calendar seasonality across all
products from demand normalised by each product's mean level and linear trend. Predictions are
de-normalised per product. Each run backtests on the last `backtest_days` (model trained only on
earlier data) and reports MAE against a seasonal-naive baseline that repeats the last observed
week, so the model has to earn its place. Series too short to train on use a weekday mean.
"""

from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

MODEL_NAME = "hist-gradient-boosting"
FALLBACK_NAME = "fallback-weekday-mean"
MIN_TRAIN_DAYS = 120
FEATURES = ["product", "dow", "month", "doy_sin", "doy_cos", "dom"]


def _to_frame(history: list[dict]) -> pd.Series:
    """Daily series indexed by date, missing days filled with zero demand."""
    if not history:
        return pd.Series(dtype=float)
    s = pd.Series(
        [float(p["units"]) for p in history],
        index=pd.to_datetime([p["date"] for p in history]),
    ).groupby(level=0).sum().clip(lower=0)
    full = pd.date_range(s.index.min(), s.index.max(), freq="D")
    return s.reindex(full, fill_value=0.0)


def _calendar(index: pd.DatetimeIndex, code: int) -> pd.DataFrame:
    doy = index.day_of_year.to_numpy()
    return pd.DataFrame(
        {
            "product": code,
            "dow": index.day_of_week.to_numpy(),
            "month": index.month.to_numpy(),
            "doy_sin": np.sin(2 * np.pi * doy / 365.25),
            "doy_cos": np.cos(2 * np.pi * doy / 365.25),
            "dom": index.day.to_numpy(),
        },
        index=index,
    )


class _Level:
    """Per-product level and linear trend, fitted on the training window."""

    def __init__(self, s: pd.Series):
        self.origin = s.index[0]
        t = (s.index - self.origin).days.to_numpy(dtype=float)
        self.mean = max(float(s.mean()), 1e-6)
        smooth = s.rolling(28, min_periods=7).mean().bfill().to_numpy() / self.mean
        slope, intercept = np.polyfit(t, smooth, 1) if len(t) > 1 else (0.0, 1.0)
        self.slope, self.intercept = float(slope), float(intercept)

    def factor(self, index: pd.DatetimeIndex) -> np.ndarray:
        t = (index - self.origin).days.to_numpy(dtype=float)
        return self.mean * np.clip(self.intercept + self.slope * t, 0.2, None)


def _fit(train: dict[str, pd.Series]):
    levels = {pid: _Level(s) for pid, s in train.items()}
    codes = {pid: i for i, pid in enumerate(train)}
    frames, targets = [], []
    for pid, s in train.items():
        frames.append(_calendar(s.index, codes[pid]))
        targets.append(s.to_numpy() / levels[pid].factor(s.index))
    model = HistGradientBoostingRegressor(
        loss="poisson",
        learning_rate=0.05,
        max_iter=300,
        max_leaf_nodes=31,
        categorical_features=[0],
        random_state=0,
    )
    model.fit(pd.concat(frames)[FEATURES], np.concatenate(targets))
    return model, levels, codes


def _predict(model, level: _Level, code: int, index: pd.DatetimeIndex) -> np.ndarray:
    raw = model.predict(_calendar(index, code)[FEATURES]) * level.factor(index)
    return np.clip(raw, 0, None)


def _seasonal_naive(train: pd.Series, index: pd.DatetimeIndex) -> np.ndarray:
    last_week = train.iloc[-7:].to_numpy()
    return np.array([last_week[i % 7] for i in range(len(index))])


def _points(index, predicted, actual=None) -> list[dict]:
    out = []
    for i, d in enumerate(index):
        p = {"date": d.date().isoformat(), "predicted": round(float(predicted[i]), 3)}
        if actual is not None:
            p["actual"] = float(actual[i])
        out.append(p)
    return out


def _fallback(pid: str, s: pd.Series, last: date, horizon_days: int) -> dict:
    index = pd.date_range(last + timedelta(days=1), periods=horizon_days, freq="D")
    if len(s):
        by_dow = s.groupby(s.index.day_of_week).mean()
        overall = float(s.mean())
        predicted = np.array([float(by_dow.get(d.day_of_week, overall)) for d in index])
    else:
        predicted = np.zeros(horizon_days)
    return {
        "product_id": pid,
        "model": FALLBACK_NAME,
        "horizon": _points(index, predicted),
        "backtest": [],
        "metrics": {"mae": None, "baseline_mae": None, "mape": None},
    }


def forecast_series(series: list[dict], horizon_days: int = 90, backtest_days: int = 90) -> list[dict]:
    frames = {item["product_id"]: _to_frame(item["history"]) for item in series}
    trainable = {pid: s for pid, s in frames.items() if len(s) >= MIN_TRAIN_DAYS + backtest_days}

    results: dict[str, dict] = {}
    for pid, s in frames.items():
        if pid not in trainable:
            last = s.index[-1].date() if len(s) else date.today()
            results[pid] = _fallback(pid, s, last, horizon_days)

    if trainable:
        # 1. Backtest: train without the last `backtest_days`, score on them.
        train = {pid: s.iloc[:-backtest_days] for pid, s in trainable.items()}
        model, levels, codes = _fit(train)
        scores = {}
        for pid, s in trainable.items():
            test = s.iloc[-backtest_days:]
            pred = _predict(model, levels[pid], codes[pid], test.index)
            naive = _seasonal_naive(train[pid], test.index)
            actual = test.to_numpy()
            nonzero = actual > 0
            scores[pid] = (
                _points(test.index, pred, actual),
                {
                    "mae": round(float(np.mean(np.abs(pred - actual))), 3),
                    "baseline_mae": round(float(np.mean(np.abs(naive - actual))), 3),
                    "mape": round(float(np.mean(np.abs(pred[nonzero] - actual[nonzero]) / actual[nonzero]) * 100), 2)
                    if nonzero.any()
                    else None,
                },
            )

        # 2. Refit on everything and forecast forward.
        model, levels, codes = _fit(trainable)
        for pid, s in trainable.items():
            index = pd.date_range(s.index[-1] + timedelta(days=1), periods=horizon_days, freq="D")
            backtest, metrics = scores[pid]
            results[pid] = {
                "product_id": pid,
                "model": MODEL_NAME,
                "horizon": _points(index, _predict(model, levels[pid], codes[pid], index)),
                "backtest": backtest,
                "metrics": metrics,
            }

    return [results[item["product_id"]] for item in series]
