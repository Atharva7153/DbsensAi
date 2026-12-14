from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import List, Dict, Any, Optional
import json
import re
import traceback
import pandas as pd
import numpy as np

from sklearn.preprocessing import StandardScaler, OneHotEncoder
from sklearn.compose import ColumnTransformer
from sklearn.impute import SimpleImputer
from sklearn.pipeline import Pipeline
from sklearn.cluster import KMeans
from sklearn.decomposition import PCA
from sklearn.metrics import silhouette_score

from langchain_core.messages import HumanMessage
from db_utils import load_dataframe_safely
from llm_factory import invoke_llm

router = APIRouter(prefix="/api/ml", tags=["Machine Learning"])


_NUMERIC_TEXT_RE = re.compile(
    r"^\s*([+-])?\s*(?:rs\.?|[$€£₹¥])?\s*([+-])?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*(%|k|m|mn|b|bn|l|cr|crore)?\s*$",
    re.IGNORECASE,
)


def extract_number(val):
    if pd.isna(val) or isinstance(val, bool):
        return np.nan
    if isinstance(val, (int, float)):
        return float(val) if np.isfinite(val) else np.nan

    val_str = str(val).strip()
    if not val_str:
        return np.nan

    match = _NUMERIC_TEXT_RE.match(val_str)
    if not match:
        return np.nan

    sign_pre, sign_post, num_part, suffix = match.groups()
    sign = -1.0 if (sign_pre == "-" or sign_post == "-") else 1.0
    if sign_pre == "-" and sign_post == "-":
        return np.nan

    try:
        base = float(num_part.replace(",", ""))
    except ValueError:
        return np.nan

    multiplier = 1.0
    if suffix:
        s = suffix.upper()
        if s == "K":
            multiplier = 1000.0
        elif s in ("M", "MN"):
            multiplier = 1000000.0
        elif s in ("B", "BN"):
            multiplier = 1000000000.0
        elif s == "L":
            multiplier = 100000.0
        elif s in ("CR", "CRORE"):
            multiplier = 10000000.0

    return sign * base * multiplier


class ClusterRequest(BaseModel):
    data: Optional[List[Dict[str, Any]]] = None
    feature_columns: List[str]
    n_clusters: int = 3
    table_name: Optional[str] = None
    db_config: Optional[Dict[str, Any]] = None
    workspace_id: Optional[str] = "default"


class SuggestionRequest(BaseModel):
    available_columns: List[str]
    table_name: str = "Dataset"


@router.post("/cluster")
def run_clustering(req: ClusterRequest):
    try:
        df = load_dataframe_safely(
            table_name=req.table_name,
            columns=req.feature_columns,
            data=req.data,
            db_config=req.db_config,
            workspace_id=req.workspace_id,
            row_limit=5000,
        )

        features = [f for f in req.feature_columns if f in df.columns]
        if len(features) < 2:
            raise ValueError("At least 2 valid feature columns are required for clustering.")

        X = df[features].copy()

        # Detect dirty numeric columns stored as strings (e.g. "$1,200", "10K")
        numeric_cols = []
        categorical_cols = []
        for col in features:
            if pd.api.types.is_bool_dtype(X[col]):
                X[col] = X[col].astype(float)
                numeric_cols.append(col)
            elif pd.api.types.is_numeric_dtype(X[col]):
                numeric_cols.append(col)
            else:
                parsed = X[col].apply(extract_number)
                if parsed.notna().mean() >= 0.7:
                    X[col] = parsed
                    numeric_cols.append(col)
                else:
                    X[col] = X[col].fillna("Unknown").astype(str)
                    # Cap ultra-high cardinality categoricals for OneHot stability
                    top_vals = X[col].value_counts().nlargest(15).index
                    X[col] = X[col].where(X[col].isin(top_vals), "Other")
                    categorical_cols.append(col)

        transformers = []
        if numeric_cols:
            transformers.append((
                "num",
                Pipeline([("imputer", SimpleImputer(strategy="median")), ("scaler", StandardScaler())]),
                numeric_cols,
            ))
        if categorical_cols:
            transformers.append((
                "cat",
                Pipeline([
                    ("imputer", SimpleImputer(strategy="most_frequent")),
                    ("ohe", OneHotEncoder(handle_unknown="ignore", sparse_output=False)),
                ]),
                categorical_cols,
            ))

        preprocessor = ColumnTransformer(transformers=transformers)
        X_scaled = preprocessor.fit_transform(X)

        n_clusters = max(2, min(int(req.n_clusters), max(2, len(X_scaled) - 1)))
        kmeans = KMeans(n_clusters=n_clusters, random_state=42, n_init="auto")
        clusters = kmeans.fit_predict(X_scaled)

        sil_score = None
        if len(set(clusters)) > 1 and len(X_scaled) > n_clusters:
            sil_score = round(float(silhouette_score(X_scaled, clusters)), 4)

        n_comp = min(2, X_scaled.shape[1])
        pca = PCA(n_components=n_comp)
        components = pca.fit_transform(X_scaled)

        plot_data = []
        for i in range(len(components)):
            item = {
                "x": float(components[i, 0]),
                "y": float(components[i, 1]) if n_comp > 1 else 0.0,
                "cluster": int(clusters[i]),
            }
            for f in features:
                val = df.iloc[i][f]
                if isinstance(val, (dict, list, tuple, set)):
                    val = json.dumps(list(val) if isinstance(val, set) else val, default=str)
                elif pd.isna(val):
                    val = None
                elif isinstance(val, (bool, np.bool_)):
                    val = bool(val)
                elif isinstance(val, (np.integer, int)):
                    val = int(val)
                elif isinstance(val, (np.floating, float)):
                    val = float(val) if np.isfinite(val) else None
                item[f] = val
            plot_data.append(item)

        df["Cluster"] = clusters
        summaries = []
        for c in range(n_clusters):
            c_data = df[df["Cluster"] == c]
            summary = {"cluster": c, "count": int(len(c_data))}
            for f in numeric_cols:
                summary[f"{f}_avg"] = round(float(X.loc[c_data.index, f].mean()), 2)
            for f in categorical_cols:
                mode_series = c_data[f].mode()
                if not mode_series.empty:
                    summary[f"{f}_top"] = str(mode_series.iloc[0])
            summaries.append(summary)

        try:
            prompt = f"""You are an expert Data Scientist. I clustered data into {n_clusters} clusters using StandardScaler + OneHotEncoder on features: {features}.
Cluster summaries:
{json.dumps(summaries, indent=2)}

Respond ONLY with a valid JSON array:
[
  {{"cluster": 0, "name": "Short Profile Name", "description": "1-2 sentence grounded summary."}}
]"""
            llm_res = invoke_llm([HumanMessage(content=prompt)], temperature=0.2, max_tokens=900)
            content = llm_res["content"]
            profiles = None
            json_match = re.search(r"```(?:json)?\s*(\[.*?\])\s*```", content, re.DOTALL)
            if json_match:
                try:
                    profiles = json.loads(json_match.group(1))
                except Exception:
                    pass
            if not profiles:
                json_match = re.search(r"\[\s*\{.*?\}\s*\]", content, re.DOTALL)
                if json_match:
                    try:
                        profiles = json.loads(json_match.group(0))
                    except Exception:
                        pass
            if profiles:
                for s in summaries:
                    for p in profiles:
                        if p.get("cluster") == s["cluster"]:
                            s["profile_name"] = p.get("name", f"Cluster {s['cluster']}")
                            s["profile_description"] = p.get("description", "")
        except Exception as e:
            print(f"Failed to generate AI cluster profiles: {e}")

        return {
            "success": True,
            "plot_data": plot_data,
            "summaries": summaries,
            "preprocessing": {
                "scaled": bool(numeric_cols),
                "one_hot_encoded": categorical_cols,
                "silhouette_score": sil_score,
            },
        }
    except Exception as e:
        error_msg = f"{str(e)}\n\nTraceback:\n{traceback.format_exc()}"
        print("ML Router Error (Cluster):", error_msg)
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/cluster-suggestions")
def get_cluster_suggestions(req: SuggestionRequest):
    try:
        prompt = f"""You are an expert Business Intelligence Analyst.
A user wants to cluster their dataset named '{req.table_name}'.
Available columns: {req.available_columns}

Suggest 3 insightful ways to cluster this data.
For each suggestion provide 'title', 'description' (1 sentence), and 'features' (2 to 4 exact column names from the list above).
Respond ONLY with a valid JSON array of objects."""

        llm_res = invoke_llm([HumanMessage(content=prompt)], temperature=0.3, max_tokens=900)
        content = llm_res["content"]
        suggestions = None
        try:
            suggestions = json.loads(content)
        except json.JSONDecodeError:
            json_match = re.search(r"\[\s*\{.*?\}\s*\]", content, re.DOTALL)
            if json_match:
                suggestions = json.loads(json_match.group(0))

        if not suggestions:
            raise ValueError("Failed to parse LLM response into JSON.")

        return {
            "success": True,
            "suggestions": suggestions,
            "provider": f"{llm_res['provider']} ({llm_res['model']})",
        }
    except Exception as e:
        print("ML Router Error (Suggestions):", e)
        raise HTTPException(status_code=500, detail=str(e))
