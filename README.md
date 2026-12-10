# DBSense AI

**Autonomous Database Intelligence, 7-Point EDA, & ML Preprocessing Benchmark Platform**

DBSense AI connects to your CSV, JSON, SQL dump, SQLite, PostgreSQL, MySQL, or MongoDB data, automatically profiles data health, indexes schema metadata into workspace-isolated ChromaDB vectors, benchmarks Raw vs. Preprocessed ML pipelines with zero data leakage, and lets you ask natural-language questions via read-only Text-to-SQL.

---

## System Architecture

| Tier | Stack | Role |
|---|---|---|
| **Frontend UI** | `React 18`, `Vite`, `TailwindCSS`, `Framer Motion`, `Recharts`, `ReactFlow` | Interactive dashboards for EDA, ML benchmarking, clustering, quality diagnostics, and AI chat (`http://localhost:3000` in dev). |
| **API Gateway** | `Node.js`, `Express.js`, `Knex.js`, `SQLite3`, `MongoDB` | Handles file uploads (`CSV`, `JSON`, `SQL`, `.db`/`.sqlite`), workspace DB isolation, AES-256-GCM DB credential storage, JWT auth, read-only SQL sanitization, and proxies to Python (`http://localhost:5001`). |
| **AI & ML Engine** | `Python`, `FastAPI`, `LangGraph`, `Pandas`, `Scikit-learn`, `ChromaDB`, `FastEmbed` | Runs multi-agent profiling, 7-point EDA, leakage-free CV ML benchmarks, K-Means + PCA clustering, and Groq/Ollama LLM synthesis (`http://127.0.0.1:8000`). |

---

## Key Capabilities & Security

- **Workspace Isolation:** Every browser session/user gets an isolated SQLite database (`backend/workspaces/<workspaceId>/dbsense.db`) and isolated ChromaDB collection (`dbsense_<workspaceId>`).
- **Read-Only SQL Safety:** LLM-generated queries allow `SELECT` and `WITH ... SELECT` CTEs, block destructive/meta keywords (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `ATTACH`, `PRAGMA`, `CREATE`, `REPLACE`, etc.), block multi-statement queries, and enforce `LIMIT 200`.
- **SSRF Protection & Encrypted Credentials:** Custom AI gateway URLs (`x-ai-gateway-url`) reject loopback/private/metadata IPs unless matching the server's configured `CUSTOM_AI_API_URL`. DB passwords are encrypted with AES-256-GCM (`ENCRYPTION_KEY`) in memory and not stored in `localStorage`.
- **Groq & Local Ollama Support:** Supports Groq with automatic `404`/`429` model discovery/fallback, or 100% private local inference via Ollama (`USE_LOCAL_LLM=true`).

---

## Pages, Graphs, & Button Guide

### 1. Upload & Connect (`/upload`)
- **What it does:** Ingests `.csv`, `.json`, `.sql`, `.db`/`.sqlite` files or connects directly to PostgreSQL, MySQL, SQLite, or MongoDB.
- **Buttons:**
  - **Upload & Analyze:** Sends the file to `/api/upload-csv`, `/api/upload-json`, `/api/upload-sql`, or `/api/upload-sqlite`, ingests rows into your isolated workspace DB, and redirects to `/processing`.
  - **Test Connection:** Calls `/api/test-db` to verify database reachability and latency without running the full pipeline.
  - **Connect & Extract Schema:** Stores encrypted connection details server-side and runs full schema extraction via `/api/connect-db`.
  - **Sample Dataset Cards:** Loads built-in demo datasets (`E-Commerce`, `Healthcare`, `Financial`, `University`) for UI exploration.

### 2. Multi-Agent Processing (`/processing`)
- **What happens:** Opens a live Server-Sent Events stream (`POST /api/analyze-stream`) running the 7-node LangGraph workflow (`Master`, `Schema`, `Relationship`, `Data Quality`, `RAG Knowledge`, `Reasoning`, `Visualization`).
- **Buttons:**
  - **Retry Analysis:** Re-triggers the pipeline if an error banner appears.
  - **Reset Pipeline:** Clears current `localStorage` analysis state.

### 3. Dataset Info — 7-Point EDA (`/dataset-info`) *(New)*
Computes exact `pandas`/`numpy` statistics across your full table to answer the 7 core data science questions:
1. **How big is the data?** → Summary KPI cards (Rows, Columns, Total Cells, Memory MB/KB, Numeric vs. Categorical split, Missing & Duplicate rates).
2. **How does the data look like?** → Tabs (**First 10 (Head)** | **Last 10 (Tail)** | **Random 10 Sample**) highlighting `NULL` cells.
3. **What is the data type of columns?** → Table showing Pandas dtype, inferred semantic type (`Numeric Continuous`, `Categorical`, `Identifier`, `Datetime`, `Numeric (Stored as Text)`), unique count/%, and **Dirty Numeric Text** flags (e.g., `"$50,000"`, `"10K"`).
4. **Are there missing values?** → **Missing % Horizontal/Vertical Bar Chart** showing which columns have nulls and their percentage, paired with a table of recommended fixes (Median/Mean/Mode/Drop).
5. **How does the data look mathematically?** → Numeric summary table (`mean`, `std`, `min`, `25%`, `median`, `75%`, `max`, `skewness`, `IQR outliers`) + categorical frequency cards.
6. **Are there any duplicate values?** → Exact duplicate row count/%, duplicate row preview table, and Primary Key candidate columns.
7. **How is the correlation between columns?** → **Color-Coded Correlation Heatmap Matrix** (green = positive correlation, red = negative correlation) + **Strongest Pairs** cards + **Multicollinearity Alerts** (`|r| >= 0.85`).
- **Buttons:**
  - **Table Dropdown / Refresh:** Reloads `/api/eda/profile` from Python for the selected table.
  - **Pearson / Spearman Toggle:** Switches the correlation heatmap between linear (Pearson) and rank-order (Spearman) correlation.
  - **AI Data Scientist Readout:** Sends the computed profile numbers to `/api/eda/ai-summary` for a grounded LLM summary.

### 4. ML Benchmark Lab — Raw vs. Preprocessed Comparison (`/model-lab`) *(New)*
Benchmarks 6 ML algorithms (`Dummy Baseline`, `Logistic/Ridge Regression`, `K-Nearest Neighbors`, `Decision Tree`, `Random Forest`, `HistGradientBoosting`) side-by-side using leakage-free cross-validation (`Pipeline` + `ColumnTransformer` fitted strictly inside each training fold).
- **What the Graph Shows:**
  - **Grouped Bar Chart (`Raw` vs. `Preprocessed`):** Compares each algorithm's score on uncleaned raw baseline data (gray bars) against your preprocessed pipeline (green bars), using **Weighted F1 (%)** for Classification or **R² Score** for Regression.
  - **Leaderboard Table:** Displays `Raw`, `Preprocessed`, `Δ Change` (green positive lift / red drop), `Overfit Gap` (`Train − CV Score`), and `Fit Time (ms)`.
- **Buttons & Modes:**
  - **Our Recommended (Tab):** Applies our auto-detected optimal pipeline (`POST /api/ml/recommend-preprocessing`) with explanations for every step.
  - **Guided Suggestions (Tab):** Shows individual suggestion cards with **Enabled / Disabled** toggles and option dropdowns so you can test turning specific preprocessing steps on/off.
  - **Custom Manual (Tab):** Full manual control over numeric/categorical imputation, scaling (`StandardScaler`, `RobustScaler`, `MinMaxScaler`, `None`), encoding (`One-Hot`, `Ordinal`), IQR outlier clipping, Yeo-Johnson skew transform, CV folds, duplicate removal, dirty-numeric parsing, and per-column **Drop** checkboxes.
  - **Compare Algorithms:** Calls `/api/ml/compare-algorithms`, runs both Raw and Preprocessed CV suites, generates the chart/leaderboard, and asks the AI Data Scientist to explain *why* scores changed.
  - **Cleaned CSV:** Downloads the preprocessed dataset as a `.csv` file.
  - **Sklearn Code / Copy Code:** Reveals and copies reproducible `scikit-learn` Python pipeline code matching your settings.

### 5. Business Intelligence (`/business-intel`)
- **What the Graphs Show:** Dynamic KPI cards + Bar, Line, Area, and Pie charts generated from your uploaded data.
- **Buttons:** Pin suggested charts, create custom AI prompt charts (`/api/generate-chart`), or delete pinned charts.

### 6. Target Analysis (`/target-analysis`)
- **What the Graphs Show:** Univariate target histogram/distribution, bivariate scatter/grouped bar plots for selected input features vs. target.
- **Buttons:** **Generate AI Report** computes variable statistics across your rows and generates a Markdown + Mermaid report via `/api/chat`.

### 7. Clustering (`/clustering`)
- **What the Graphs Show:** **2D PCA Scatter Plot** colored by K-Means cluster (computed after `StandardScaler` + `OneHotEncoder` + `SimpleImputer`), plus cluster summary cards and silhouette score.
- **Buttons:**
  - **AI Auto-Suggest:** Calls `/api/ml/cluster-suggestions` to recommend 3 insightful feature sets. Clicking a suggestion card immediately updates features and runs clustering.
  - **Run Clustering:** Calls `/api/ml/cluster` with the selected features and cluster count `k`.

### 8. Schema Explorer, Quality Metrics, Data Explorer, & AI Insights
- **Schema Explorer (`/schema-explorer`):** Interactive ER diagram (`ReactFlow` / `Mermaid`) showing tables and foreign-key/inferred relationships.
- **Quality Metrics (`/quality-metrics`):** Completeness bar chart, attribute type donut, missing ratios, cardinality chart, and row/cell problem diagnostics.
- **Data Explorer (`/data-explorer`):** Searchable tabular browser of ingested tables.
- **AI Insights (`/insights`):** Grounded anomaly, quality, schema, and business insights generated by `ReasoningAgent`.

### 9. AI Data Assistant (`/rag-knowledge`)
- **What it does:** Hybrid **Schema-RAG + Text-to-SQL** assistant. Displays indexed ChromaDB schema chunks and measured retrieval latency in the right panel.
- **Buttons:**
  - **Suggested Prompts / Send:** Calls `POST /api/rag-query`, retrieves relevant schema chunks from ChromaDB (`/api/rag-retrieve`), writes a read-only SQL query with self-correction, executes it against your isolated DB, and shows the answer + executed SQL + retrieved chunks.

---

## Quick Start (Local Development)

### Prerequisites
- `Node.js` (v18+)
- `Python` (3.10+)
- A Groq API key (or local Ollama running `qwen3:8b`)

### 1. Install Dependencies
```bash
npm run install:all       # Mac / Linux
npm run install:all:win   # Windows
```

### 2. Configure `.env`
Create **one** `.env` file in the root `DbsensAi/` folder (copy `.env.example`):
```env
PORT=5001
AI_LAYER_URL=http://127.0.0.1:8000
USE_LOCAL_LLM=false
GROQ_API_KEY=your_groq_api_key_here
```

### 3. Run the Application
```bash
npm run dev       # Mac / Linux
npm run dev:win   # Windows
```
- **Frontend:** `http://localhost:3000`
- **Backend API:** `http://localhost:5001`
- **Python AI Docs:** `http://127.0.0.1:8000/docs`

---

## Summary

DBSense AI combines deterministic Python analytics (`pandas`, `numpy`, `scikit-learn`) with LLM orchestration (`LangGraph`, `Groq` / `Ollama`) and workspace-isolated storage (`SQLite` + `ChromaDB`). Users can upload or connect any structured database, immediately inspect its complete 7-point mathematical & correlation profile on **Dataset Info**, interactively experiment with **Raw vs. Preprocessed** machine learning pipelines in **ML Benchmark Lab**, cluster records with proper feature scaling, and query tables safely in plain English via read-only **Text-to-SQL**.
