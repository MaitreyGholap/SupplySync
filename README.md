# SupplySync — Smart Supply Chain & Inventory Intelligence

**Live Demo (frontend):** [supply-sync on Vercel](https://supply-sync-xztv-cu45pk6uu-maitreygholaps-projects.vercel.app/dashboard)

SupplySync tracks inventory across warehouses, measures supplier reliability from real purchase orders,
forecasts demand per product with scikit-learn, and turns those forecasts into restock, stockout,
overstock, supplier and demand alerts.

## Architecture

```
React (Vite)  ──/api──▶  Node.js / Express  ──▶  MongoDB Atlas
  client/                  server/                 (products, suppliers, stock movements,
                             │                       purchase orders, forecasts, alerts, users)
                             └──POST /forecast──▶  Python FastAPI + scikit-learn
                                                     ml/
```

- **client/** — React 18 dashboards (dashboard, inventory CRUD, suppliers, analytics, alerts).
- **server/** — Express 5 REST API, Mongoose 8, JWT auth (bcrypt), role-based access (admin / manager / viewer),
  alert engine, analytics computed from the database.
- **ml/** — stateless forecasting service. Node sends each product's daily demand history; the service
  returns a 180-day forecast plus a 180-day backtest scored against a seasonal-naive baseline.

## Forecasting model

- One global `HistGradientBoostingRegressor` (Poisson loss) over all products, trained on calendar features
  (day of week, month, day of year, day of month) and product id, on demand normalised by each product's level
  and linear trend.
- Demand = units shipped **plus** units lost to stockouts, so stockouts do not teach the model that demand fell.
- Backtest: train on everything except the last 180 days, predict them, compare with a seasonal-naive forecast
  that repeats the last observed week. On the seeded data the model's MAE is ~43% lower than the baseline
  (`npm run forecast` prints the current numbers).
- Products with too little history fall back to a weekday mean; if the ML service is down, the API falls back
  to a 28-day moving average and labels the forecast `moving-average`.

## Alerts

| Alert | Rule |
|---|---|
| Stockout (critical) | quantity = 0 |
| Restock (critical) | days of cover (stock ÷ forecast daily demand) < supplier's measured lead time |
| Restock (warning) | cover < lead time + 7 days, or stock ≤ minimum |
| Overstock (info) | stock ≥ 90% of max and > 60 days of cover |
| Demand (info) | next-30-day forecast ≥ 125% of last-30-day demand |
| Supplier (warning) | on-time delivery < 85% |

Recommended order quantity = forecast demand × (lead time + 30 days) − stock on hand.
Alerts are keyed by condition, so re-running never duplicates them, read state is kept, and alerts resolve
themselves when the condition clears.

## KPIs (Analytics page, last 90 days unless noted)

- **Fill rate** — shipped ÷ (shipped + lost demand).
- **Stockout frequency** — stockout episodes per month.
- **Avg lead time** — order → receipt, received purchase orders.
- **Inventory accuracy** — 1 − |cycle-count adjustments| ÷ units moved.
- **Warehouse utilisation** — units on hand ÷ total max capacity.
- **Turnover** — 365-day cost of goods shipped ÷ average month-end inventory value.

## Data

The catalogue (48 products, 10 suppliers) is seeded with two years of daily history from a deterministic
simulation: category seasonality (festive packaging peaks, summer food & beverage), weekly patterns, trend,
noise, a reorder-point policy and supplier lead times whose lateness follows each supplier's reliability.

Optional real demand: download `train.csv` from Kaggle's
[Store Item Demand Forecasting Challenge](https://www.kaggle.com/competitions/demand-forecasting-kernels-only/data)
into `server/data/kaggle/train.csv` (git-ignored) and re-run `npm run seed`; items 1–48 then drive the products' demand.

## Running locally

Requirements: Node 20.6+, Python 3.11+, a MongoDB Atlas cluster (free M0 works).

```bash
# 1. API
cd server
npm install
cp .env.example .env        # then fill in MONGODB_URI and JWT_SECRET
npm run seed                # loads catalogue + 2 years of history (wipes the database)

# 2. Forecasting service
cd ../ml
python -m venv .venv
.venv/Scripts/pip install -r requirements.txt      # macOS/Linux: .venv/bin/pip
.venv/Scripts/python -m uvicorn app.main:app --port 8000

# 3. Forecasts + alerts, then start the API
cd ../server
npm run forecast
npm run dev                 # http://localhost:5000

# 4. Frontend
cd ../client
npm install
npm run dev                 # http://localhost:5173 (proxies /api to :5000)
```

Demo logins: `admin@supplysync.com / admin123`, `manager@supplysync.com / manager123`.

### Tests

```bash
cd server && npm test                         # API, alert engine, analytics, generator (in-memory MongoDB)
cd ml && .venv/Scripts/python -m pytest -q    # forecasting service (needs requirements-dev.txt)
```

> On Windows 11 with Smart App Control on, scikit-learn's compiled files are blocked; the ML service needs it off
> (or run the service in the cloud).

## Deploying

| Part | Host | Config |
|---|---|---|
| Frontend | Vercel project, root `client/` | `client/vercel.json` proxies `/api/*` to the API project, so no CORS or build-time URL is needed |
| API | Vercel project, root `server/` | `server/api/index.js` runs the Express app as one serverless function; env `MONGODB_URI`, `JWT_SECRET`, `ML_URL` |
| ML service | Render free web service | `render.yaml` blueprint (sleeps when idle; first forecast run wakes it) |
| Database | MongoDB Atlas M0 | Network Access must allow the serverless hosts (0.0.0.0/0; access still needs the DB password over TLS) |

Re-run `npm run seed` and `npm run forecast` locally (pointing at the same Atlas cluster) to reset the demo data.

## API

| Method | Path | Notes |
|---|---|---|
| POST | `/api/auth/login` | `{email, password}` → `{token, user}` |
| GET | `/api/auth/me` | current user |
| GET/POST | `/api/products` | list / create (admin, manager) |
| PUT/DELETE | `/api/products/:id` | update / delete (cascades movements, forecast, alerts) |
| POST | `/api/products/:id/movements` | `{type: in/out/adjust, quantity}` |
| GET/POST | `/api/suppliers`, PUT `/api/suppliers/:id` | reliability metrics included |
| GET/POST | `/api/purchase-orders`, PATCH `/:id/receive` | receiving adds stock and updates metrics |
| GET | `/api/alerts`, PATCH `/api/alerts/:id/read` | unresolved alerts |
| POST | `/api/forecasts/run` | re-forecast all products, refresh alerts |
| GET | `/api/forecasts/:productId` | horizon, backtest, metrics |
| GET | `/api/dashboard`, `/api/analytics` | dashboard and analytics data |
