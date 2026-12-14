"""
EDA Profile Router for DBSense AI (Dataset Info Page)
Answers the 7 foundational Exploratory Data Analysis (EDA) questions
using exact deterministic Pandas/NumPy computations.
"""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import List, Dict, Any, Optional
import json
import numpy as np
import pandas as pd
from langchain_core.messages import HumanMessage

from db_utils import load_dataframe_safely
from ml_router import extract_number
from llm_factory import invoke_llm

router = APIRouter(prefix="/api/eda", tags=["Exploratory Data Analysis"])


class EdaProfileRequest(BaseModel):
    table_name: Optional[str] = None
    data: Optional[List[Dict[str, Any]]] = None
    db_config: Optional[Dict[str, Any]] = None
    workspace_id: Optional[str] = "default"
    row_limit: int = 50000


class EdaSummaryRequest(BaseModel):
    profile: Dict[str, Any]
    table_name: str = "Dataset"


def _clean_value(v):
    if v is None:
        return None
    if isinstance(v, (bool, np.bool_)):
        return bool(v)
    if isinstance(v, (np.integer, int)):
        return int(v)
    if isinstance(v, (np.floating, float)):
        if not np.isfinite(v):
            return None
        return round(float(v), 4)
    try:
        if pd.isna(v):
            return None
    except Exception:
        pass
    if isinstance(v, (pd.Timestamp, np.datetime64)):
        return str(v)
    if isinstance(v, (dict, list, tuple, set)):
        return json.dumps(list(v) if isinstance(v, set) else v, default=str)
    return str(v) if not isinstance(v, (str, int, float, bool)) else v


def _normalize_dataframe(df: pd.DataFrame) -> pd.DataFrame:
    df_norm = df.copy()
    for col in df_norm.columns:
        if df_norm[col].dtype == object or str(df_norm[col].dtype) == "object":
            has_unhashable = df_norm[col].dropna().apply(lambda v: isinstance(v, (dict, list, tuple, set))).any()
            if has_unhashable:
                df_norm[col] = df_norm[col].apply(
                    lambda v: json.dumps(list(v) if isinstance(v, set) else v, default=str)
                    if isinstance(v, (dict, list, tuple, set))
                    else v
                )
    return df_norm.replace(r"^\s*$", np.nan, regex=True)


def _serialize_records(df_slice: pd.DataFrame) -> List[Dict[str, Any]]:
    records = []
    for _, row in df_slice.iterrows():
        records.append({col: _clean_value(row[col]) for col in df_slice.columns})
    return records


def _infer_semantic_type(series: pd.Series, col_name: str) -> Dict[str, Any]:
    non_null = series.dropna()
    n_total = len(series)
    n_unique = int(non_null.nunique()) if len(non_null) > 0 else 0
    lower_name = col_name.lower()

    if pd.api.types.is_bool_dtype(series):
        return {"semantic_type": "Boolean", "dirty_numeric": False}

    if pd.api.types.is_datetime64_any_dtype(series):
        return {"semantic_type": "Datetime", "dirty_numeric": False}

    if pd.api.types.is_numeric_dtype(series) and not pd.api.types.is_bool_dtype(series):
        if (lower_name == "id" or lower_name.endswith("_id")) and n_unique >= max(1, int(0.8 * max(len(non_null), 1))):
            return {"semantic_type": "Identifier (Numeric)", "dirty_numeric": False}
        if pd.api.types.is_integer_dtype(series) and n_unique <= 15:
            return {"semantic_type": "Numeric Discrete / Category", "dirty_numeric": False}
        return {"semantic_type": "Numeric Continuous", "dirty_numeric": False}

    # Object / string inspection
    str_vals = non_null.astype(str).str.strip()
    str_vals = str_vals[str_vals != ""]
    if len(str_vals) == 0:
        return {"semantic_type": "Empty / Text", "dirty_numeric": False}

    # Check if string actually represents numbers/currency (e.g. "$1,200", "10K")
    parsed_nums = str_vals.head(300).apply(extract_number)
    if parsed_nums.notna().mean() >= 0.8:
        return {"semantic_type": "Numeric (Stored as Text)", "dirty_numeric": True}

    # Check if string represents dates
    if any(k in lower_name for k in ("date", "time", "created", "updated", "dob", "year")):
        parsed_dates = pd.to_datetime(str_vals.head(200), errors="coerce", format="mixed")
        if parsed_dates.notna().mean() >= 0.75:
            return {"semantic_type": "Datetime (String)", "dirty_numeric": False}

    if lower_name == "id" or lower_name.endswith("_id") or (n_unique == n_total and n_total > 20):
        return {"semantic_type": "Identifier / Unique Text", "dirty_numeric": False}

    if n_unique <= 20 or (n_total > 0 and (n_unique / max(len(non_null), 1)) < 0.2):
        return {"semantic_type": "Categorical", "dirty_numeric": False}

    return {"semantic_type": "Text (High Cardinality)", "dirty_numeric": False}


@router.post("/profile")
def get_eda_profile(req: EdaProfileRequest):
    try:
        df = load_dataframe_safely(
            table_name=req.table_name,
            data=req.data,
            db_config=req.db_config,
            workspace_id=req.workspace_id,
            row_limit=req.row_limit,
        )

        # Normalize unhashable cells and empty strings to NaN for accurate diagnostics
        df_clean = _normalize_dataframe(df)

        rows, cols = df_clean.shape
        total_cells = int(rows * cols)
        memory_bytes = int(df_clean.memory_usage(deep=True).sum())

        # Build numeric-parsed copy for mathematical & correlation analysis
        df_num = pd.DataFrame(index=df_clean.index)
        column_types = []
        missing_columns = []
        numeric_math = []
        categorical_math = []

        semantic_counts = {"numeric": 0, "categorical": 0, "datetime": 0, "boolean": 0, "other": 0}

        for col in df_clean.columns:
            series = df_clean[col]
            raw_dtype = str(series.dtype)
            non_null_count = int(series.notna().sum())
            null_count = int(series.isna().sum())
            null_pct = round((null_count / max(rows, 1)) * 100, 2)
            unique_count = int(series.dropna().nunique())
            unique_pct = round((unique_count / max(non_null_count, 1)) * 100, 2) if non_null_count > 0 else 0.0

            sem_info = _infer_semantic_type(series, col)
            sem_type = sem_info["semantic_type"]

            if "Numeric" in sem_type:
                semantic_counts["numeric"] += 1
            elif "Datetime" in sem_type:
                semantic_counts["datetime"] += 1
            elif "Boolean" in sem_type:
                semantic_counts["boolean"] += 1
            elif "Categorical" in sem_type:
                semantic_counts["categorical"] += 1
            else:
                semantic_counts["other"] += 1

            samples = [_clean_value(v) for v in series.dropna().head(3).tolist()]
            column_types.append({
                "name": col,
                "raw_dtype": raw_dtype,
                "semantic_type": sem_type,
                "dirty_numeric": sem_info["dirty_numeric"],
                "non_null_count": non_null_count,
                "null_count": null_count,
                "null_pct": null_pct,
                "unique_count": unique_count,
                "unique_pct": unique_pct,
                "sample_values": samples,
            })

            # Missing value recommendations
            if null_pct > 50:
                fix_hint = "Consider dropping column (>50% missing)"
                severity = "high"
            elif null_pct > 0:
                fix_hint = "Impute (median/mean)" if "Numeric" in sem_type else "Impute (mode / 'Unknown')"
                severity = "warning" if null_pct >= 10 else "low"
            else:
                fix_hint = "No missing values"
                severity = "healthy"

            missing_columns.append({
                "column": col,
                "missing_count": null_count,
                "missing_pct": null_pct,
                "non_null_count": non_null_count,
                "severity": severity,
                "recommended_fix": fix_hint,
            })

            # Mathematical summary
            is_bool_col = pd.api.types.is_bool_dtype(series)
            is_real_num = pd.api.types.is_numeric_dtype(series) and not is_bool_col
            if is_real_num or sem_info["dirty_numeric"]:
                num_s = pd.to_numeric(series, errors="coerce") if is_real_num else series.apply(extract_number)
                num_s = num_s.replace([np.inf, -np.inf], np.nan)
                valid = num_s.dropna()
                if len(valid) > 0:
                    df_num[col] = num_s
                    q25 = float(valid.quantile(0.25))
                    q50 = float(valid.quantile(0.50))
                    q75 = float(valid.quantile(0.75))
                    iqr = q75 - q25
                    lower = q25 - 1.5 * iqr
                    upper = q75 + 1.5 * iqr
                    iqr_outliers = int(((valid < lower) | (valid > upper)).sum()) if iqr > 0 else 0
                    skew_val = float(valid.skew()) if len(valid) > 2 else 0.0
                    kurt_val = float(valid.kurt()) if len(valid) > 3 else 0.0
                    mean_val = float(valid.mean())
                    std_val = float(valid.std(ddof=1)) if len(valid) > 1 else 0.0
                    numeric_math.append({
                        "column": col,
                        "count": int(len(valid)),
                        "mean": round(mean_val, 4) if np.isfinite(mean_val) else 0.0,
                        "std": round(std_val, 4) if np.isfinite(std_val) else 0.0,
                        "min": round(float(valid.min()), 4),
                        "q25": round(q25, 4),
                        "median": round(q50, 4),
                        "q75": round(q75, 4),
                        "max": round(float(valid.max()), 4),
                        "iqr": round(iqr, 4),
                        "skewness": round(skew_val, 3) if np.isfinite(skew_val) else 0.0,
                        "kurtosis": round(kurt_val, 3) if np.isfinite(kurt_val) else 0.0,
                        "zeros": int((valid == 0).sum()),
                        "negatives": int((valid < 0).sum()),
                        "iqr_outliers": iqr_outliers,
                    })
            else:
                valid = series.dropna().astype(str)
                if len(valid) > 0:
                    vc = valid.value_counts()
                    top_val = str(vc.index[0])
                    top_freq = int(vc.iloc[0])
                    categorical_math.append({
                        "column": col,
                        "count": int(len(valid)),
                        "unique": int(valid.nunique()),
                        "top": top_val[:60],
                        "freq": top_freq,
                        "top_pct": round((top_freq / len(valid)) * 100, 2),
                    })

        # 2. Preview slices
        head_rows = _serialize_records(df_clean.head(10))
        tail_rows = _serialize_records(df_clean.tail(10))
        sample_rows = _serialize_records(df_clean.sample(min(10, rows), random_state=42)) if rows > 0 else []

        # 4. Overall missing
        total_missing_cells = int(df_clean.isna().sum().sum())
        total_missing_pct = round((total_missing_cells / max(total_cells, 1)) * 100, 2)

        # 6. Duplicates
        dup_mask = df_clean.duplicated(keep="first")
        dup_count = int(dup_mask.sum())
        dup_pct = round((dup_count / max(rows, 1)) * 100, 2)
        dup_preview = _serialize_records(df_clean[df_clean.duplicated(keep=False)].head(15)) if dup_count > 0 else []
        pk_candidates = [
            c["name"] for c in column_types
            if c["null_count"] == 0 and c["unique_count"] == rows and rows > 0
        ]

        # 7. Correlations
        num_cols_for_corr = [c for c in df_num.columns if df_num[c].nunique(dropna=True) > 1][:20]
        pearson_matrix = []
        spearman_matrix = []
        top_pairs = []
        multicollinearity_alerts = []

        if len(num_cols_for_corr) >= 2:
            p_corr = df_num[num_cols_for_corr].corr(method="pearson").fillna(0.0)
            s_corr = df_num[num_cols_for_corr].corr(method="spearman").fillna(0.0)

            for r_col in num_cols_for_corr:
                pearson_matrix.append({
                    "row": r_col,
                    "values": {c_col: round(float(p_corr.loc[r_col, c_col]), 3) for c_col in num_cols_for_corr},
                })
                spearman_matrix.append({
                    "row": r_col,
                    "values": {c_col: round(float(s_corr.loc[r_col, c_col]), 3) for c_col in num_cols_for_corr},
                })

            for i in range(len(num_cols_for_corr)):
                for j in range(i + 1, len(num_cols_for_corr)):
                    c1, c2 = num_cols_for_corr[i], num_cols_for_corr[j]
                    pr = round(float(p_corr.loc[c1, c2]), 3)
                    sr = round(float(s_corr.loc[c1, c2]), 3)
                    top_pairs.append({
                        "col1": c1,
                        "col2": c2,
                        "pearson": pr,
                        "spearman": sr,
                        "abs_pearson": abs(pr),
                        "strength": (
                            "Very Strong" if abs(pr) >= 0.8 else
                            "Strong" if abs(pr) >= 0.6 else
                            "Moderate" if abs(pr) >= 0.4 else
                            "Weak"
                        ),
                    })
                    if abs(pr) >= 0.85:
                        multicollinearity_alerts.append({
                            "col1": c1,
                            "col2": c2,
                            "pearson": pr,
                            "note": f"High correlation ({pr}) — consider dropping one for linear models.",
                        })

            top_pairs.sort(key=lambda x: x["abs_pearson"], reverse=True)

        return {
            "success": True,
            "table_name": req.table_name or "Dataset",
            "size": {
                "rows": rows,
                "columns": cols,
                "total_cells": total_cells,
                "memory_kb": round(memory_bytes / 1024, 2),
                "memory_mb": round(memory_bytes / (1024 * 1024), 3),
                "semantic_counts": semantic_counts,
            },
            "preview": {
                "columns": list(df_clean.columns),
                "head": head_rows,
                "tail": tail_rows,
                "sample": sample_rows,
            },
            "column_types": column_types,
            "missing": {
                "total_missing_cells": total_missing_cells,
                "total_missing_pct": total_missing_pct,
                "columns_with_missing": sum(1 for m in missing_columns if m["missing_count"] > 0),
                "columns": sorted(missing_columns, key=lambda x: x["missing_pct"], reverse=True),
            },
            "math": {
                "numeric": numeric_math,
                "categorical": categorical_math,
            },
            "duplicates": {
                "duplicate_rows": dup_count,
                "duplicate_pct": dup_pct,
                "preview": dup_preview,
                "pk_candidates": pk_candidates,
            },
            "correlation": {
                "columns": num_cols_for_corr,
                "pearson": pearson_matrix,
                "spearman": spearman_matrix,
                "top_pairs": top_pairs[:15],
                "multicollinearity_alerts": multicollinearity_alerts,
            },
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/ai-summary")
def get_eda_ai_summary(req: EdaSummaryRequest):
    try:
        profile = req.profile or {}
        compact = {
            "table_name": req.table_name,
            "size": profile.get("size"),
            "missing": {
                "total_missing_pct": (profile.get("missing") or {}).get("total_missing_pct"),
                "top_missing": [
                    c for c in (profile.get("missing") or {}).get("columns", [])
                    if c.get("missing_count", 0) > 0
                ][:6],
            },
            "duplicates": {
                "duplicate_rows": (profile.get("duplicates") or {}).get("duplicate_rows"),
                "duplicate_pct": (profile.get("duplicates") or {}).get("duplicate_pct"),
            },
            "numeric_math": (profile.get("math") or {}).get("numeric", [])[:8],
            "top_correlations": (profile.get("correlation") or {}).get("top_pairs", [])[:6],
            "dirty_numeric_cols": [
                c["name"] for c in profile.get("column_types", []) if c.get("dirty_numeric")
            ],
        }

        prompt = f"""You are a Senior Data Scientist reviewing an exploratory data analysis (EDA) profile.
Using ONLY the exact numbers in the JSON below, give a crisp, practical Data Scientist readout covering:
1. Dataset size & data health (missingness, duplicates, dirty string-numeric columns)
2. Key mathematical/distribution observations (skewness, outliers)
3. Top correlation & multicollinearity findings
4. Top 3 recommended preprocessing actions before modeling.

EDA Profile JSON:
{json.dumps(compact, indent=2)}

Keep your answer concise, structured with bullet points, and grounded strictly in the provided values."""

        res = invoke_llm([HumanMessage(content=prompt)], temperature=0.2, max_tokens=900)
        return {
            "success": True,
            "summary": res["content"],
            "provider": f"{res['provider']} ({res['model']})",
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
