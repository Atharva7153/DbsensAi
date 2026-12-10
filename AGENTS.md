# AGENTS.md — Team Boundaries & Vibe-Coding Rules for DBSense

**READ THIS FILE BEFORE MAKING ANY CODE CHANGES.**

This repository is split into **two parallel products** inside one codebase so two teams can build features simultaneously **without Git merge conflicts**:

1. **DBSense Business** (`frontend/src/apps/business/`, `backend/routes/business/`) — Owned by the **Business Team** (2 developers).
2. **DBSense AI** (`frontend/src/apps/ai/`, `backend/routes/ai/`, `ai-layer/eda_router.py`, `ai-layer/ml_router.py`, `ai-layer/benchmark_router.py`, `ai-layer/agents/`) — Owned by the **AI Team** (1 developer).

---

## 1. Mandatory Shared-File Warning Rule (CRITICAL)

Before editing **ANY** file listed under **Shared Core** below (or any file containing `⚠️ SHARED CORE FILE — TEAM COORDINATION REQUIRED` at the top):

1. **STOP before editing the shared file.**
2. **WARN the user clearly in chat**, listing:
   - The exact shared file path(s) that need changes.
   - Why a shared file must be modified instead of an isolated app file.
   - A reminder for the user to **notify the other teammates** (`DBSense Business` / `DBSense AI`) so nobody else edits that file at the same time.
3. **Wait for the user's explicit confirmation** before modifying the shared file (unless the user already confirmed after being warned).

---

## 2. Folder Ownership Map

### Business Team Zone (`DBSense Business`)
Safe to edit freely when working on **DBSense Business**:
- `frontend/src/apps/business/**`
  - `pages/BusinessLanding.jsx` (Business homepage)
  - `pages/BusinessIntel.jsx`
  - `pages/BusinessInsights.jsx`
  - `pages/BusinessCopilot.jsx`
  - `components/BusinessSidebar.jsx`, `components/BusinessLayout.jsx`
  - `routes.jsx`
- `backend/routes/business/**` (add new Business-only Express routes here)

**Rule:** If you are working on DBSense Business, **DO NOT edit** `frontend/src/apps/ai/**`, `ai-layer/ml_router.py`, `ai-layer/eda_router.py`, or `ai-layer/benchmark_router.py`.

### AI Team Zone (`DBSense AI`)
Safe to edit freely when working on **DBSense AI**:
- `frontend/src/apps/ai/**`
  - `pages/AiLanding.jsx` (AI & ML Studio homepage)
  - `pages/DatasetInfo.jsx`, `pages/ModelLab.jsx`, `pages/TargetAnalysis.jsx`, `pages/Clustering.jsx`, `pages/SchemaExplorer.jsx`, `pages/QualityMetrics.jsx`, `pages/DataExplorer.jsx`, `pages/AiInsights.jsx`, `pages/RAGKnowledge.jsx`
  - `components/AiSidebar.jsx`, `components/AiLayout.jsx`, `components/TableNode.jsx`
  - `routes.jsx`
- `backend/routes/ai/**` (add new AI-only Express proxy routes here)
- `ai-layer/eda_router.py`, `ai-layer/ml_router.py`, `ai-layer/benchmark_router.py`, `ai-layer/agents/**`

**Rule:** If you are working on DBSense AI, **DO NOT edit** `frontend/src/apps/business/**` or `backend/routes/business/**`.

### Shared Core Zone (⚠️ WARN USER FIRST BEFORE EDITING)
Used by **BOTH** products—editing here can cause merge conflicts or break the other team's app:
- `frontend/src/shared/**` (`config/appVersion.js`, `context/ServerStatusContext.jsx`, `lib/*`, `components/*`, `pages/Upload.jsx`, `pages/Processing.jsx`, `pages/Architecture.jsx`, `pages/Team.jsx`, `pages/UnifiedLanding.jsx`)
- `frontend/src/App.jsx`, `frontend/src/main.jsx`, `frontend/src/index.css`, `frontend/vite.config.js`
- `backend/server.js`, `backend/config/**`, `backend/lib/**`, `backend/services/**`, `backend/routes/*.js`
- `ai-layer/main.py`, `ai-layer/context.py`, `ai-layer/db_utils.py`, `ai-layer/llm_factory.py`, `ai-layer/requirements.txt`
- `package.json`, `frontend/package.json`, `backend/package.json`, `.env.example`, `Dockerfile`

---

## 3. Running Each Edition

- **DBSense Business only:** `npm run dev:business:win` (Windows) or `npm run dev:business` (Mac/Linux) — Homepage `/` renders **DBSense Business**.
- **DBSense AI only:** `npm run dev:ai:win` (Windows) or `npm run dev:ai` (Mac/Linux) — Homepage `/` renders **DBSense AI**.
- **Unified switcher mode:** `npm run dev:win` (Windows) or `npm run dev` (Mac/Linux) — Homepage `/` lets you select or switch between Business and AI.

---

## 4. Merge-Conflict Prevention Checklist for Agents

- Always ask or verify whether the task is for **DBSense Business** or **DBSense AI** if unclear.
- Add new pages/components/routes inside `apps/business/` or `apps/ai/`, **never** in `App.jsx` or `shared/` unless strictly shared.
- Never move or rename shared utilities without warning the user first.
- Keep new backend Business APIs in `backend/routes/business/` and new AI proxy APIs in `backend/routes/ai/`, only mounting them in `backend/server.js` after warning teammates.
