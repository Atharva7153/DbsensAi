# DBSense Platform — Dual Edition (DBSense Business & DBSense AI)

DBSense is segregated into **two independent editions** sharing one hardened backend/AI engine so multiple teammates (and AI vibe-coding agents) can develop **DBSense Business** and **DBSense AI** in parallel **without Git merge conflicts**.

---

## Editions & Homepage Behavior

| Edition | Launch Command (Windows) | Launch Command (Mac/Linux) | Homepage (`/`) & Purpose |
|---|---|---|---|
| **DBSense Business** | `npm run dev:business:win` | `npm run dev:business` | Renders **DBSense Business** (`/business-intel`, `/insights`, `/rag-knowledge`) for small & enterprise business BI. |
| **DBSense AI** | `npm run dev:ai:win` | `npm run dev:ai` | Renders **DBSense AI** (`/dataset-info`, `/model-lab`, `/target-analysis`, `/schema-explorer`, `/quality-metrics`, `/data-explorer`, `/clustering`, `/insights`, `/rag-knowledge`) for Data Analysis, EDA & ML. |
| **Unified Switcher** | `npm run dev:win` | `npm run dev` | Lets you pick or switch between **DBSense Business** and **DBSense AI** on `/` and via the Navbar toggle. |

> **Frontend-only shortcuts:** `npm run frontend:business` or `npm run frontend:ai` (runs Vite on `http://localhost:3000` with `--mode business` or `--mode ai`).

---

## Team Ownership & Zero-Conflict Folder Structure

To avoid merge conflicts while your **Business team (2 devs)** and **AI team (1 dev)** work simultaneously:

```text
DbsensAi/
├── AGENTS.md                        # Mandatory rules for all AI / vibe-coding agents
├── .cursorrules                     # Mirror rules for Cursor/IDE AI agents
├── frontend/src/
│   ├── apps/
│   │   ├── business/                # 🟢 BUSINESS TEAM ONLY (UI, pages, sidebar, routes)
│   │   │   ├── pages/               # BusinessLanding, BusinessIntel, BusinessInsights, BusinessCopilot
│   │   │   ├── components/          # BusinessSidebar, BusinessLayout
│   │   │   └── routes.jsx
│   │   └── ai/                      # 🔵 AI TEAM ONLY (UI, pages, sidebar, routes)
│   │       ├── pages/               # AiLanding, DatasetInfo, ModelLab, TargetAnalysis, Clustering, etc.
│   │       ├── components/          # AiSidebar, AiLayout, TableNode
│   │       └── routes.jsx
│   ├── shared/                      # ⚠️ SHARED CORE — WARN TEAMMATES BEFORE EDITING
│   │   ├── config/appVersion.js     # Active edition detection (business / ai / unified)
│   │   ├── lib/                     # apiClient, analysisState, sqlParser, contentReviewer
│   │   ├── context/                 # ServerStatusContext
│   │   ├── components/              # Navbar, AiSettingsModal, DebugMenu, Mermaid
│   │   └── pages/                   # Upload, Processing, Architecture, Team, UnifiedLanding
│   └── App.jsx                      # ⚠️ SHARED — Delegates to business/routes.jsx & ai/routes.jsx
├── backend/
│   ├── routes/
│   │   ├── business/                # 🟢 BUSINESS TEAM ONLY (add new Business endpoints here)
│   │   ├── ai/                      # 🔵 AI TEAM ONLY (add new AI proxy endpoints here)
│   │   └── *.js                     # ⚠️ SHARED CORE ROUTES — WARN TEAMMATES BEFORE EDITING
│   ├── config/, lib/, services/, server.js  # ⚠️ SHARED CORE — WARN TEAMMATES BEFORE EDITING
└── ai-layer/
    ├── eda_router.py, ml_router.py, benchmark_router.py, agents/  # 🔵 AI TEAM PRIMARY ZONE
    └── main.py, context.py, db_utils.py, llm_factory.py           # ⚠️ SHARED CORE — WARN BEFORE EDITING
```

---

## ⚠️ Shared-File Warning Rule (For Humans & Vibe-Coding Agents)

Every shared file has a `⚠️ SHARED CORE FILE — TEAM COORDINATION REQUIRED` banner at the top, and `AGENTS.md` / `.cursorrules` instruct AI coding agents automatically:

1. **Stay in your own lane:**
   - Business team edits only `frontend/src/apps/business/**` and `backend/routes/business/**`.
   - AI team edits only `frontend/src/apps/ai/**`, `backend/routes/ai/**`, and AI/ML routers in `ai-layer/`.
2. **If a feature requires changing a Shared Core file** (`frontend/src/shared/**`, `App.jsx`, `backend/server.js`, `backend/lib/*`, `backend/routes/*.js`, `ai-layer/main.py`, `package.json`):
   - **Your AI agent MUST warn you first** with the exact file path(s) before making any edit.
   - **Tell your teammates** in chat/Slack/Discord that you are modifying that shared file, get a quick thumbs-up, and merge/pull promptly.
3. **Git branch workflow:**
   - Business team works on `feat/business-<feature>` branches.
   - AI team works on `feat/ai-<feature>` branches.
   - Because routes, layouts, sidebars, and pages live in separate folders, merging both branches into `main` will not conflict.

---

## Quick Start (Local Development)

### Prerequisites
- `Node.js` (v18+)
- `Python` (3.10+)
- A Groq API key (or local Ollama running `qwen3:8b`)

### 1. Install Dependencies
```bash
npm install
npm run install:all       # Mac / Linux
npm run install:all:win   # Windows
```

### 2. Configure `.env`
Copy `.env.example` to `.env` in `DbsensAi/`:
```env
PORT=5001
AI_LAYER_URL=http://127.0.0.1:8000
USE_LOCAL_LLM=false
GROQ_API_KEY=your_groq_api_key_here
```

### 3. Start Servers
- **DBSense Business:** `npm run dev:business:win` (Windows) / `npm run dev:business` (Mac/Linux)
- **DBSense AI:** `npm run dev:ai:win` (Windows) / `npm run dev:ai` (Mac/Linux)
- **Both (Switcher):** `npm run dev:win` (Windows) / `npm run dev` (Mac/Linux)

URLs:
- Frontend: `http://localhost:3000`
- Backend API: `http://localhost:5001`
- AI Layer Docs: `http://127.0.0.1:8000/docs`
