"""
ML Benchmark & Preprocessing Comparison Router for DBSense AI.
Compares multiple ML algorithms on Raw/Minimal Data vs. Preprocessed Data
with zero data leakage (ColumnTransformer + Pipeline inside K-Fold CV),
supporting Recommended, Guided Suggestions, and Custom Manual preprocessing.
"""

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from typing import List, Dict, Any, Optional
import json
import time
import traceback
import numpy as np
import pandas as pd

from sklearn.model_selection import StratifiedKFold, KFold, cross_validate
from sklearn.compose import ColumnTransformer
from sklearn.pipeline import Pipeline
from sklearn.impute import SimpleImputer
from sklearn.preprocessing import (
    StandardScaler,
    RobustScaler,
    MinMaxScaler,
    OneHotEncoder,
    OrdinalEncoder,
    PowerTransformer,
    LabelEncoder,
    FunctionTransformer,
)
from sklearn.metrics import make_scorer, precision_score, recall_score
from sklearn.dummy import DummyClassifier, DummyRegressor
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.neighbors import KNeighborsClassifier, KNeighborsRegressor
from sklearn.tree import DecisionTreeClassifier, DecisionTreeRegressor
from sklearn.ensemble import (
    RandomForestClassifier,
    RandomForestRegressor,
    HistGradientBoostingClassifier,
    HistGradientBoostingRegressor,
)
from langchain_core.messages import HumanMessage

from db_utils import load_dataframe_safely
from ml_router import extract_number
from llm_factory import invoke_llm

router = APIRouter(prefix="/api/ml", tags=["ML Benchmark Lab"])


class PreprocessingRecommendRequest(BaseModel):
    table_name: Optional[str] = None
    target_column: str
    task_type: Optional[str] = None
    data: Optional[List[Dict[str, Any]]] = None
    db_config: Optional[Dict[str, Any]] = None
    workspace_id: Optional[str] = "default"


class PreprocessingConfig(BaseModel):
    drop_columns: List[str] = []
    drop_duplicates: bool = True
    parse_dirty_numeric: bool = True
    numeric_imputation: str = "median"       # median | mean | most_frequent | drop_rows
    categorical_imputation: str = "most_frequent"  # most_frequent | constant_unknown | drop_rows
    outlier_strategy: str = "none"           # none | iqr_clip
    skew_transform: str = "none"             # none | yeo_johnson
    encoding: str = "onehot"                 # onehot | ordinal
    scaling: str = "standard"                # standard | robust | minmax | none
    handle_imbalance: bool = False
    cv_folds: int = 5


class CompareAlgorithmsRequest(BaseModel):
    table_name: Optional[str] = None
    target_column: str
    task_type: Optional[str] = None          # classification | regression (auto if None)
    data: Optional[List[Dict[str, Any]]] = None
    db_config: Optional[Dict[str, Any]] = None
    workspace_id: Optional[str] = "default"
    preprocessing: PreprocessingConfig = PreprocessingConfig()
    algorithms: Optional[List[str]] = None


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


def _is_real_numeric_dtype(series: pd.Series) -> bool:
    return bool(pd.api.types.is_numeric_dtype(series) and not pd.api.types.is_bool_dtype(series))


def _detect_task_type(target_series: pd.Series) -> str:
    clean = target_series.dropna()
    if clean.empty:
        return "classification"
    if pd.api.types.is_bool_dtype(clean):
        return "classification"
    if not _is_real_numeric_dtype(clean) and _is_dirty_numeric(clean):
        clean = clean.apply(extract_number).dropna()
        if clean.empty:
            return "classification"
    if _is_real_numeric_dtype(clean):
        n_unique = clean.nunique()
        if pd.api.types.is_integer_dtype(clean) and n_unique <= 15:
            return "classification"
        if n_unique <= 10 and np.all(np.mod(clean, 1) == 0):
            return "classification"
        return "regression"
    return "classification"


def _is_dirty_numeric(series: pd.Series) -> bool:
    if pd.api.types.is_bool_dtype(series) or pd.api.types.is_numeric_dtype(series):
        return False
    non_null = series.dropna().astype(str).str.strip()
    non_null = non_null[non_null != ""]
    if len(non_null) < 5:
        return False
    parsed = non_null.head(300).apply(extract_number)
    return float(parsed.notna().mean()) >= 0.8


def _iqr_clip_array(X):
    X_arr = np.array(X, dtype=float, copy=True)
    if X_arr.ndim == 1:
        X_arr = X_arr.reshape(-1, 1)
    for col_idx in range(X_arr.shape[1]):
        col = X_arr[:, col_idx]
        valid = col[~np.isnan(col)]
        if len(valid) < 4:
            continue
        q1, q3 = np.percentile(valid, [25, 75])
        iqr = q3 - q1
        if iqr > 0:
            lower, upper = q1 - 1.5 * iqr, q3 + 1.5 * iqr
            X_arr[:, col_idx] = np.clip(col, lower, upper)
    return X_arr


@router.post("/recommend-preprocessing")
def recommend_preprocessing(req: PreprocessingRecommendRequest):
    try:
        df = load_dataframe_safely(
            table_name=req.table_name,
            data=req.data,
            db_config=req.db_config,
            workspace_id=req.workspace_id,
            row_limit=20000,
        )
        df = _normalize_dataframe(df)

        if req.target_column not in df.columns:
            raise ValueError(f"Target column '{req.target_column}' not found in dataset.")

        target_series = df[req.target_column]
        task_type = req.task_type if req.task_type in ("classification", "regression") else _detect_task_type(target_series)
        n_rows = len(df)
        n_dedup_rows = max(1, len(df.drop_duplicates()))

        target_warning = None
        if task_type == "classification":
            n_target_uniq = int(target_series.dropna().nunique())
            if n_target_uniq > 25:
                target_warning = (
                    f"Target '{req.target_column}' has {n_target_uniq} unique values. "
                    "During benchmarking, only the top 15 most frequent classes will be evaluated (others grouped into 'Other') for speed and stability. "
                    "Consider choosing a categorical label or numeric metric column instead."
                )

        drop_cols = []
        drop_reasons = {}
        dirty_num_cols = []
        skewed_cols = []
        outlier_cols = []
        high_card_cols = []
        missing_num = False
        missing_cat = False

        feature_cols = [c for c in df.columns if c != req.target_column]
        col_metadata = []

        # Parsed target for leakage check if numeric
        target_num = None
        if _is_real_numeric_dtype(target_series):
            target_num = pd.to_numeric(target_series, errors="coerce").replace([np.inf, -np.inf], np.nan)
        elif _is_dirty_numeric(target_series):
            target_num = target_series.apply(extract_number).replace([np.inf, -np.inf], np.nan)

        for col in feature_cols:
            s = df[col]
            miss_pct = float(s.isna().mean() * 100)
            n_uniq = int(s.dropna().nunique())
            lower_c = col.lower()
            dirty = _is_dirty_numeric(s)
            is_num = _is_real_numeric_dtype(s) or dirty

            reason = None
            if n_uniq <= 1:
                reason = "Constant column (zero variance)"
            elif miss_pct > 65:
                reason = f"Too many missing values ({round(miss_pct, 1)}%)"
            elif (lower_c == "id" or lower_c.endswith("_id") or lower_c.startswith("id_")) and n_uniq >= max(5, int(0.75 * n_dedup_rows)):
                reason = "Identifier column (causes overfitting)"
            elif not is_num and not pd.api.types.is_bool_dtype(s) and n_uniq >= max(25, int(0.85 * n_dedup_rows)):
                reason = "High-cardinality unique text"

            if not reason and is_num and target_num is not None:
                num_s = pd.to_numeric(s, errors="coerce") if _is_real_numeric_dtype(s) else s.apply(extract_number)
                num_s = num_s.replace([np.inf, -np.inf], np.nan)
                joined = pd.concat([num_s, target_num], axis=1).dropna()
                if len(joined) >= 10 and joined.iloc[:, 0].std() > 0 and joined.iloc[:, 1].std() > 0:
                    corr = abs(float(joined.iloc[:, 0].corr(joined.iloc[:, 1])))
                    if np.isfinite(corr) and corr >= 0.99:
                        reason = f"Potential target leakage (|r| = {round(corr, 3)})"

            if reason:
                drop_cols.append(col)
                drop_reasons[col] = reason

            if dirty:
                dirty_num_cols.append(col)

            if is_num:
                if miss_pct > 0:
                    missing_num = True
                num_s = (pd.to_numeric(s, errors="coerce") if _is_real_numeric_dtype(s) else s.apply(extract_number)).replace([np.inf, -np.inf], np.nan).dropna()
                if len(num_s) > 4:
                    sk = abs(float(num_s.skew()))
                    if np.isfinite(sk) and sk > 1.0:
                        skewed_cols.append(col)
                    q1, q3 = float(num_s.quantile(0.25)), float(num_s.quantile(0.75))
                    iqr = q3 - q1
                    if iqr > 0 and (((num_s < q1 - 1.5 * iqr) | (num_s > q3 + 1.5 * iqr)).mean() > 0.02):
                        outlier_cols.append(col)
            else:
                if miss_pct > 0:
                    missing_cat = True
                if n_uniq > 15:
                    high_card_cols.append(col)

        # Ensure Recommended mode never drops 100% of feature columns
        if len(drop_cols) == len(feature_cols) and len(feature_cols) >= 1:
            keep_col = min(
                feature_cols,
                key=lambda c: (int(df[c].dropna().nunique()) <= 1, float(df[c].isna().mean())),
            )
            drop_cols = [c for c in drop_cols if c != keep_col]
            drop_reasons.pop(keep_col, None)

        dup_count = int(df.duplicated().sum())
        imbalance_detected = False
        if task_type == "classification":
            vc = target_series.dropna().value_counts(normalize=True)
            if len(vc) >= 2 and float(vc.min()) < 0.25:
                imbalance_detected = True

        rec_scaling = "robust" if outlier_cols else "standard"
        rec_outlier = "iqr_clip" if outlier_cols else "none"
        rec_skew = "yeo_johnson" if skewed_cols else "none"
        rec_num_imp = "median" if (skewed_cols or outlier_cols) else "mean"
        rec_encoding = "onehot" if len(high_card_cols) == 0 else "onehot"

        for col in feature_cols:
            col_metadata.append({
                "name": col,
                "is_numeric": bool(_is_real_numeric_dtype(df[col]) or col in dirty_num_cols),
                "dirty_numeric": col in dirty_num_cols,
                "missing_pct": round(float(df[col].isna().mean() * 100), 2),
                "unique_count": int(df[col].dropna().nunique()),
                "recommended_drop": col in drop_cols,
                "drop_reason": drop_reasons.get(col),
            })

        recommended_config = {
            "drop_columns": drop_cols,
            "drop_duplicates": dup_count > 0 and n_dedup_rows >= 8,
            "parse_dirty_numeric": len(dirty_num_cols) > 0,
            "numeric_imputation": rec_num_imp,
            "categorical_imputation": "most_frequent",
            "outlier_strategy": rec_outlier,
            "skew_transform": rec_skew,
            "encoding": rec_encoding,
            "scaling": rec_scaling,
            "handle_imbalance": imbalance_detected,
            "cv_folds": 5 if n_rows >= 50 else (3 if n_rows >= 15 else 2),
        }

        suggestions = [
            {
                "id": "drop_columns",
                "title": "Drop Non-Informative / Leakage Columns",
                "reason": f"Found {len(drop_cols)} column(s) that are IDs, constant, >65% missing, or leakage risks." if drop_cols else "No problematic columns detected.",
                "impact": "Prevents overfitting and removes noise.",
                "affected_columns": drop_cols,
                "recommended": len(drop_cols) > 0,
                "field": "drop_columns",
            },
            {
                "id": "drop_duplicates",
                "title": "Remove Exact Duplicate Rows",
                "reason": f"Detected {dup_count} duplicate rows ({round(dup_count / max(n_rows, 1) * 100, 1)}%)." if dup_count > 0 else "No duplicate rows detected.",
                "impact": "Stops validation folds from leaking duplicate training rows.",
                "affected_columns": [],
                "recommended": dup_count > 0,
                "field": "drop_duplicates",
            },
            {
                "id": "parse_dirty_numeric",
                "title": "Parse Currency / Suffix Strings to Numbers",
                "reason": f"Columns {dirty_num_cols} contain formatted numbers (e.g., '$1,200', '10K') stored as text." if dirty_num_cols else "All numeric columns are already clean numeric types.",
                "impact": "Unlocks mathematical scaling & regression instead of treating numbers as categories.",
                "affected_columns": dirty_num_cols,
                "recommended": len(dirty_num_cols) > 0,
                "field": "parse_dirty_numeric",
            },
            {
                "id": "numeric_imputation",
                "title": f"Numeric Missing Value Strategy ({rec_num_imp.title()})",
                "reason": "Median resists outlier pull in skewed columns." if rec_num_imp == "median" else "Mean preserves distribution center for symmetric features.",
                "impact": "Eliminates NaN crashes cleanly inside CV folds.",
                "recommended_value": rec_num_imp,
                "options": ["median", "mean", "most_frequent", "drop_rows"],
                "recommended": missing_num or True,
                "field": "numeric_imputation",
            },
            {
                "id": "outlier_strategy",
                "title": "Outlier Clipping (IQR Winsorization)" if outlier_cols else "Outlier Handling (None Needed)",
                "reason": f"Columns {outlier_cols} have >2% extreme IQR outliers." if outlier_cols else "Outlier rate is low.",
                "impact": "Stabilizes Linear, Ridge, Logistic, and KNN models.",
                "recommended_value": rec_outlier,
                "options": ["none", "iqr_clip"],
                "recommended": len(outlier_cols) > 0,
                "field": "outlier_strategy",
            },
            {
                "id": "skew_transform",
                "title": "Skewness Power Transform (Yeo-Johnson)",
                "reason": f"Columns {skewed_cols} have |skew| > 1.0." if skewed_cols else "Numeric distributions are reasonably symmetric.",
                "impact": "Makes skewed distributions more Gaussian for linear models.",
                "recommended_value": rec_skew,
                "options": ["none", "yeo_johnson"],
                "recommended": len(skewed_cols) > 0,
                "field": "skew_transform",
            },
            {
                "id": "scaling",
                "title": f"Feature Scaling ({'RobustScaler' if rec_scaling == 'robust' else 'StandardScaler'})",
                "reason": "RobustScaler uses median/IQR so outliers don't distort distances." if rec_scaling == "robust" else "StandardScaler puts all numeric features on equal footing.",
                "impact": "Dramatically boosts KNN, Logistic Regression, and Ridge Regression.",
                "recommended_value": rec_scaling,
                "options": ["standard", "robust", "minmax", "none"],
                "recommended": True,
                "field": "scaling",
            },
        ]

        if task_type == "classification":
            suggestions.append({
                "id": "handle_imbalance",
                "title": "Class Imbalance Weighting (balanced)",
                "reason": "Minority class is <25% of target labels." if imbalance_detected else "Target classes are reasonably balanced.",
                "impact": "Improves Minority-class Recall and Macro/Weighted F1.",
                "recommended": imbalance_detected,
                "field": "handle_imbalance",
            })

        return {
            "success": True,
            "target_column": req.target_column,
            "task_type": task_type,
            "target_warning": target_warning,
            "rows": n_rows,
            "columns_count": len(df.columns),
            "duplicates_count": dup_count,
            "recommended_config": recommended_config,
            "suggestions": suggestions,
            "columns": col_metadata,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


def _build_models(task_type: str, handle_imbalance: bool, selected_algos: Optional[List[str]] = None, max_neighbors: int = 5):
    cw = "balanced" if handle_imbalance else None
    k = max(1, min(5, int(max_neighbors)))
    if task_type == "classification":
        catalog = {
            "Dummy Baseline": DummyClassifier(strategy="most_frequent"),
            "Logistic Regression": LogisticRegression(max_iter=400, class_weight=cw, random_state=42),
            "K-Nearest Neighbors": KNeighborsClassifier(n_neighbors=k),
            "Decision Tree": DecisionTreeClassifier(max_depth=8, class_weight=cw, random_state=42),
            "Random Forest": RandomForestClassifier(n_estimators=50, max_depth=10, class_weight=cw, random_state=42, n_jobs=1),
            "HistGradientBoosting": HistGradientBoostingClassifier(max_iter=50, max_depth=6, min_samples_leaf=5, random_state=42),
        }
    else:
        catalog = {
            "Dummy Baseline": DummyRegressor(strategy="mean"),
            "Ridge Regression": Ridge(alpha=1.0, random_state=42),
            "K-Nearest Neighbors": KNeighborsRegressor(n_neighbors=k),
            "Decision Tree": DecisionTreeRegressor(max_depth=8, random_state=42),
            "Random Forest": RandomForestRegressor(n_estimators=50, max_depth=10, random_state=42, n_jobs=1),
            "HistGradientBoosting": HistGradientBoostingRegressor(max_iter=50, max_depth=6, min_samples_leaf=5, random_state=42),
        }
    if selected_algos:
        filtered = {k: v for k, v in catalog.items() if k in selected_algos}
        if filtered:
            return filtered
    return catalog


def _safe_nanmean(arr) -> Optional[float]:
    vals = np.asarray(arr, dtype=float)
    finite = vals[np.isfinite(vals)]
    if len(finite) == 0:
        return None
    return float(np.mean(finite))


def _evaluate_suite(X: pd.DataFrame, y: np.ndarray, preprocessor: ColumnTransformer, task_type: str, cv_splitter, handle_imbalance: bool, selected_algos: Optional[List[str]] = None, max_neighbors: int = 5):
    models = _build_models(task_type, handle_imbalance, selected_algos, max_neighbors=max_neighbors)
    scoring = (
        {
            "accuracy": "accuracy",
            "f1": "f1_weighted",
            "precision": make_scorer(precision_score, average="weighted", zero_division=0),
            "recall": make_scorer(recall_score, average="weighted", zero_division=0),
        }
        if task_type == "classification"
        else {"r2": "r2", "rmse": "neg_root_mean_squared_error", "mae": "neg_mean_absolute_error"}
    )

    results = []
    for name, est in models.items():
        pipe = Pipeline([("prep", preprocessor), ("model", est)])
        start = time.time()
        try:
            cv_res = cross_validate(
                pipe,
                X,
                y,
                cv=cv_splitter,
                scoring=scoring,
                return_train_score=True,
                error_score=np.nan,
            )
            fit_ms = round((time.time() - start) * 1000, 1)

            if task_type == "classification":
                test_acc = _safe_nanmean(cv_res["test_accuracy"])
                test_f1 = _safe_nanmean(cv_res["test_f1"])
                train_f1 = _safe_nanmean(cv_res["train_f1"])
                test_prec = _safe_nanmean(cv_res["test_precision"])
                test_rec = _safe_nanmean(cv_res["test_recall"])
                if test_f1 is None or test_acc is None:
                    results.append({
                        "algorithm": name,
                        "primary_metric": None,
                        "error": "All cross-validation folds failed for this model.",
                        "fit_time_ms": fit_ms,
                    })
                    continue
                train_val = train_f1 if train_f1 is not None else test_f1
                overfit_gap = round(max(0.0, train_val - test_f1) * 100, 2)
                results.append({
                    "algorithm": name,
                    "primary_metric": round(test_f1 * 100, 2),
                    "accuracy": round(test_acc * 100, 2),
                    "f1": round(test_f1 * 100, 2),
                    "precision": round((test_prec if test_prec is not None else 0.0) * 100, 2),
                    "recall": round((test_rec if test_rec is not None else 0.0) * 100, 2),
                    "train_score": round(train_val * 100, 2),
                    "overfit_gap": overfit_gap,
                    "fit_time_ms": fit_ms,
                })
            else:
                test_r2 = _safe_nanmean(cv_res["test_r2"])
                train_r2 = _safe_nanmean(cv_res["train_r2"])
                neg_rmse = _safe_nanmean(cv_res["test_rmse"])
                neg_mae = _safe_nanmean(cv_res["test_mae"])
                if test_r2 is None or neg_rmse is None or neg_mae is None:
                    results.append({
                        "algorithm": name,
                        "primary_metric": None,
                        "error": "All cross-validation folds failed for this model.",
                        "fit_time_ms": fit_ms,
                    })
                    continue
                train_val = train_r2 if train_r2 is not None else test_r2
                overfit_gap = round(max(0.0, train_val - test_r2), 4)
                results.append({
                    "algorithm": name,
                    "primary_metric": round(test_r2, 4),
                    "r2": round(test_r2, 4),
                    "rmse": round(-neg_rmse, 4),
                    "mae": round(-neg_mae, 4),
                    "train_score": round(train_val, 4),
                    "overfit_gap": overfit_gap,
                    "fit_time_ms": fit_ms,
                })
        except Exception as err:
            results.append({
                "algorithm": name,
                "primary_metric": None,
                "error": str(err),
                "fit_time_ms": round((time.time() - start) * 1000, 1),
            })
    return results


def _generate_pipeline_code(target_col: str, task_type: str, cfg: PreprocessingConfig, num_cols: List[str], cat_cols: List[str], best_algo: str) -> str:
    scaler_cls = {
        "standard": "StandardScaler()",
        "robust": "RobustScaler()",
        "minmax": "MinMaxScaler()",
        "none": "'passthrough'",
    }.get(cfg.scaling, "StandardScaler()")
    cw_arg = ", class_weight='balanced'" if (task_type == "classification" and cfg.handle_imbalance) else ""
    if task_type == "classification":
        model_map = {
            "Dummy Baseline": "DummyClassifier(strategy='most_frequent')",
            "Logistic Regression": f"LogisticRegression(max_iter=400{cw_arg}, random_state=42)",
            "K-Nearest Neighbors": "KNeighborsClassifier(n_neighbors=5)",
            "Decision Tree": f"DecisionTreeClassifier(max_depth=8{cw_arg}, random_state=42)",
            "Random Forest": f"RandomForestClassifier(n_estimators=50, max_depth=10{cw_arg}, random_state=42)",
            "HistGradientBoosting": "HistGradientBoostingClassifier(max_iter=50, max_depth=6, min_samples_leaf=5, random_state=42)",
        }
        model_import = "from sklearn.ensemble import RandomForestClassifier, HistGradientBoostingClassifier\nfrom sklearn.linear_model import LogisticRegression\nfrom sklearn.neighbors import KNeighborsClassifier\nfrom sklearn.tree import DecisionTreeClassifier\nfrom sklearn.dummy import DummyClassifier"
    else:
        model_map = {
            "Dummy Baseline": "DummyRegressor(strategy='mean')",
            "Ridge Regression": "Ridge(alpha=1.0, random_state=42)",
            "K-Nearest Neighbors": "KNeighborsRegressor(n_neighbors=5)",
            "Decision Tree": "DecisionTreeRegressor(max_depth=8, random_state=42)",
            "Random Forest": "RandomForestRegressor(n_estimators=50, max_depth=10, random_state=42)",
            "HistGradientBoosting": "HistGradientBoostingRegressor(max_iter=50, max_depth=6, min_samples_leaf=5, random_state=42)",
        }
        model_import = "from sklearn.ensemble import RandomForestRegressor, HistGradientBoostingRegressor\nfrom sklearn.linear_model import Ridge\nfrom sklearn.neighbors import KNeighborsRegressor\nfrom sklearn.tree import DecisionTreeRegressor\nfrom sklearn.dummy import DummyRegressor"

    model_expr = model_map.get(best_algo, list(model_map.values())[0])
    num_imp_strat = cfg.numeric_imputation if cfg.numeric_imputation != "drop_rows" else "median"
    cat_imp_strat = "constant" if cfg.categorical_imputation == "constant_unknown" else "most_frequent"

    extra_prep_imports = []
    num_step_lines = [f"    ('imputer', SimpleImputer(strategy='{num_imp_strat}')),"]
    iqr_helper = ""
    if cfg.outlier_strategy == "iqr_clip":
        extra_prep_imports.append("FunctionTransformer")
        iqr_helper = """
def iqr_clip_array(X):
    X_arr = np.array(X, dtype=float, copy=True)
    for j in range(X_arr.shape[1]):
        col = X_arr[:, j]
        valid = col[~np.isnan(col)]
        if len(valid) >= 4:
            q1, q3 = np.percentile(valid, [25, 75])
            iqr = q3 - q1
            if iqr > 0:
                X_arr[:, j] = np.clip(col, q1 - 1.5 * iqr, q3 + 1.5 * iqr)
    return X_arr
"""
        num_step_lines.append("    ('iqr_clip', FunctionTransformer(iqr_clip_array)),")
    if cfg.skew_transform == "yeo_johnson":
        extra_prep_imports.append("PowerTransformer")
        num_step_lines.append("    ('power', PowerTransformer(method='yeo-johnson', standardize=False)),")
    if cfg.scaling != "none":
        num_step_lines.append(f"    ('scaler', {scaler_cls}),")

    extra_imp_str = (", " + ", ".join(extra_prep_imports)) if extra_prep_imports else ""
    np_import = "import numpy as np\n" if cfg.outlier_strategy == "iqr_clip" else ""
    transformer_entries = []
    if num_cols:
        transformer_entries.append("    ('num', Pipeline(num_steps), numeric_cols),")
    if cat_cols:
        transformer_entries.append("    ('cat', Pipeline(cat_steps), categorical_cols),")
    transformers_block = "\n".join(transformer_entries)

    cv_cls = "StratifiedKFold" if task_type == "classification" else "KFold"
    scoring_name = "f1_weighted" if task_type == "classification" else "r2"

    return f"""import pandas as pd
{np_import}from sklearn.model_selection import {cv_cls}, cross_val_score
from sklearn.compose import ColumnTransformer
from sklearn.pipeline import Pipeline
from sklearn.impute import SimpleImputer
from sklearn.preprocessing import StandardScaler, RobustScaler, MinMaxScaler, OneHotEncoder, OrdinalEncoder{extra_imp_str}
{model_import}
{iqr_helper}
# Target: {target_col} ({task_type})
numeric_cols = {num_cols}
categorical_cols = {cat_cols}

num_steps = [
{chr(10).join(num_step_lines)}
]

cat_steps = [
    ('imputer', SimpleImputer(strategy='{cat_imp_strat}', fill_value='Unknown')),
    ('encoder', {'OneHotEncoder(handle_unknown="ignore", sparse_output=False)' if cfg.encoding == 'onehot' else 'OrdinalEncoder(handle_unknown="use_encoded_value", unknown_value=-1)'}),
]

preprocessor = ColumnTransformer([
{transformers_block}
])

# Best benchmarked model: {best_algo}
pipeline = Pipeline([
    ('prep', preprocessor),
    ('model', {model_expr}),
])

# Example leakage-free evaluation:
# df = pd.read_csv('your_dataset.csv')
# X, y = df[numeric_cols + categorical_cols], df['{target_col}']
# cv = {cv_cls}(n_splits={cfg.cv_folds}, shuffle=True, random_state=42)
# scores = cross_val_score(pipeline, X, y, cv=cv, scoring='{scoring_name}')
# print(f'Mean {scoring_name}: {{scores.mean():.4f}}')
"""


def _execute_compare_algorithms(req: CompareAlgorithmsRequest, progress_cb=None):
    try:
        if progress_cb:
            progress_cb("loading_data", 15)
        df_raw = load_dataframe_safely(
            table_name=req.table_name,
            data=req.data,
            db_config=req.db_config,
            workspace_id=req.workspace_id,
            row_limit=20000,
        )
        df_raw = _normalize_dataframe(df_raw)

        if req.target_column not in df_raw.columns:
            raise ValueError(f"Target column '{req.target_column}' not found.")

        # Drop rows where target itself is missing (required for supervised comparison)
        df_raw = df_raw.dropna(subset=[req.target_column]).reset_index(drop=True)
        if len(df_raw) < 6:
            raise ValueError("At least 6 valid rows with non-null target values are required to benchmark models (built-in sample tables only include 2-3 preview rows; upload a CSV/SQL/DB with 6+ rows).")

        task_type = req.task_type if req.task_type in ("classification", "regression") else _detect_task_type(df_raw[req.target_column])
        cfg = req.preprocessing

        # Group ultra-high-cardinality classification targets (e.g. URL/name columns) into top 15 + 'Other'
        if task_type == "classification":
            t_str = df_raw[req.target_column].astype(str)
            if t_str.nunique() > 20:
                top_classes = t_str.value_counts().nlargest(15).index
                df_raw[req.target_column] = t_str.where(t_str.isin(top_classes), "Other")
            # Ensure >= 2 classes exist
            if df_raw[req.target_column].astype(str).nunique() < 2:
                raise ValueError(f"Target column '{req.target_column}' has fewer than 2 distinct classes after grouping.")

        # Prepare Target (parse dirty-numeric targets like '10L' or '72.9k' and drop placeholders like '--')
        y_raw_series = df_raw[req.target_column]
        if task_type == "regression":
            if pd.api.types.is_bool_dtype(y_raw_series):
                df_raw[req.target_column] = y_raw_series.astype(float)
            elif not pd.api.types.is_numeric_dtype(y_raw_series):
                y_parsed = y_raw_series.apply(extract_number).replace([np.inf, -np.inf], np.nan)
                valid_mask = y_parsed.notna()
                df_raw = df_raw.loc[valid_mask].copy()
                df_raw[req.target_column] = y_parsed.loc[valid_mask].astype(float)
                df_raw = df_raw.reset_index(drop=True)
                if len(df_raw) < 6:
                    raise ValueError(f"At least 6 valid numeric rows are required for regression on '{req.target_column}'.")
            else:
                y_num = pd.to_numeric(y_raw_series, errors="coerce").replace([np.inf, -np.inf], np.nan)
                valid_mask = y_num.notna()
                df_raw = df_raw.loc[valid_mask].copy()
                df_raw[req.target_column] = y_num.loc[valid_mask].astype(float)
                df_raw = df_raw.reset_index(drop=True)
                if len(df_raw) < 6:
                    raise ValueError(f"At least 6 finite numeric rows are required for regression on '{req.target_column}'.")

        # ── PREPROCESSED DATASET (User's Recommended / Guided / Custom pipeline) ──
        df_prep = df_raw.copy()
        if cfg.drop_duplicates:
            df_prep = df_prep.drop_duplicates().reset_index(drop=True)

        drop_set = [c for c in cfg.drop_columns if c in df_prep.columns and c != req.target_column]
        if drop_set:
            df_prep = df_prep.drop(columns=drop_set)

        feature_cols = [c for c in df_prep.columns if c != req.target_column]
        if not feature_cols:
            raise ValueError("All feature columns were dropped! Keep at least 1 feature column.")

        # Dirty numeric parsing
        if cfg.parse_dirty_numeric:
            for c in feature_cols:
                if _is_dirty_numeric(df_prep[c]):
                    df_prep[c] = df_prep[c].apply(extract_number)

        # Normalize boolean columns to strings so categorical encoders & CSV export handle them without numpy bool quantile errors
        for c in feature_cols:
            if pd.api.types.is_bool_dtype(df_prep[c]):
                df_prep[c] = df_prep[c].map(lambda v: str(v) if pd.notna(v) else np.nan)

        if cfg.numeric_imputation == "drop_rows":
            num_check = [c for c in feature_cols if _is_real_numeric_dtype(df_prep[c])]
            if num_check:
                df_prep = df_prep.dropna(subset=num_check).reset_index(drop=True)
        if cfg.categorical_imputation == "drop_rows":
            cat_check = [c for c in feature_cols if not _is_real_numeric_dtype(df_prep[c])]
            if cat_check:
                df_prep = df_prep.dropna(subset=cat_check).reset_index(drop=True)

        if len(df_prep) < 6:
            raise ValueError("Too few rows remain after row-dropping filters (<6 rows). Switch imputation away from 'drop_rows' or uncheck duplicate removal.")

        X_prep = df_prep[feature_cols].copy()
        prep_num_cols = [c for c in feature_cols if _is_real_numeric_dtype(X_prep[c])]
        prep_cat_cols = [c for c in feature_cols if c not in prep_num_cols]

        for c in prep_num_cols:
            X_prep[c] = pd.to_numeric(X_prep[c], errors="coerce").replace([np.inf, -np.inf], np.nan)

        for c in prep_cat_cols:
            # Cap extreme cardinality for safe OneHot memory usage
            s_str = X_prep[c].where(X_prep[c].notna(), np.nan)
            top_set = set(s_str.dropna().astype(str).value_counts().nlargest(20).index)
            X_prep[c] = [
                str(v) if pd.notna(v) and str(v) in top_set else ("Other" if pd.notna(v) else np.nan)
                for v in s_str.tolist()
            ]

        num_steps = []
        imp_strat = cfg.numeric_imputation if cfg.numeric_imputation in ("median", "mean", "most_frequent") else "median"
        num_steps.append(("imputer", SimpleImputer(strategy=imp_strat, keep_empty_features=True)))
        if cfg.outlier_strategy == "iqr_clip":
            num_steps.append(("iqr_clip", FunctionTransformer(_iqr_clip_array)))
        if cfg.skew_transform == "yeo_johnson":
            num_steps.append(("power", PowerTransformer(method="yeo-johnson", standardize=False)))
        if cfg.scaling == "standard":
            num_steps.append(("scaler", StandardScaler()))
        elif cfg.scaling == "robust":
            num_steps.append(("scaler", RobustScaler()))
        elif cfg.scaling == "minmax":
            num_steps.append(("scaler", MinMaxScaler()))

        cat_steps = []
        if cfg.categorical_imputation == "constant_unknown":
            cat_steps.append(("imputer", SimpleImputer(strategy="constant", fill_value="Unknown", keep_empty_features=True)))
        else:
            cat_steps.append(("imputer", SimpleImputer(strategy="most_frequent", keep_empty_features=True)))

        if cfg.encoding == "ordinal":
            cat_steps.append(("encoder", OrdinalEncoder(handle_unknown="use_encoded_value", unknown_value=-1)))
        else:
            cat_steps.append(("encoder", OneHotEncoder(handle_unknown="ignore", sparse_output=False)))

        prep_transformers = []
        if prep_num_cols:
            prep_transformers.append(("num", Pipeline(num_steps), prep_num_cols))
        if prep_cat_cols:
            prep_transformers.append(("cat", Pipeline(cat_steps), prep_cat_cols))
        prep_preprocessor = ColumnTransformer(prep_transformers)

        if task_type == "classification":
            le_p = LabelEncoder()
            y_prep = le_p.fit_transform(df_prep[req.target_column].astype(str))
            min_c = int(pd.Series(y_prep).value_counts().min())
            if min_c >= 2:
                prep_folds = max(2, min(int(cfg.cv_folds), min_c, 5))
                prep_cv = StratifiedKFold(n_splits=prep_folds, shuffle=True, random_state=42)
            else:
                prep_folds = max(2, min(int(cfg.cv_folds), len(df_prep) // 3, 5))
                prep_cv = KFold(n_splits=prep_folds, shuffle=True, random_state=42)
        else:
            y_prep = df_prep[req.target_column].astype(float).to_numpy()
            prep_folds = max(2, min(int(cfg.cv_folds), len(df_prep) // 3, 5))
            prep_cv = KFold(n_splits=prep_folds, shuffle=True, random_state=42)

        min_train_samples = max(1, len(y_prep) - int(np.ceil(len(y_prep) / prep_folds)))

        if progress_cb:
            progress_cb("evaluating_models", 45)
        prep_results = _evaluate_suite(
            X_prep,
            y_prep,
            prep_preprocessor,
            task_type,
            prep_cv,
            handle_imbalance=cfg.handle_imbalance,
            selected_algos=req.algorithms,
            max_neighbors=min_train_samples,
        )

        # Rank and format multi-algorithm benchmark results
        comparison = []
        for p in prep_results:
            score = p.get("primary_metric")
            comparison.append({
                "algorithm": p["algorithm"],
                "score": score,
                "preprocessed_score": score,
                "accuracy": p.get("accuracy"),
                "f1": p.get("f1"),
                "precision": p.get("precision"),
                "recall": p.get("recall"),
                "r2": p.get("r2"),
                "rmse": p.get("rmse"),
                "mae": p.get("mae"),
                "train_score": p.get("train_score"),
                "overfit_gap": p.get("overfit_gap"),
                "fit_time_ms": p.get("fit_time_ms"),
                "error": p.get("error"),
                "preprocessed": p,
            })

        comparison.sort(key=lambda x: (x["score"] is None, -(x["score"] if x["score"] is not None else 0.0)))
        for idx, entry in enumerate(comparison, start=1):
            entry["rank"] = idx

        valid_comp = [c for c in comparison if c["score"] is not None]
        best_entry = valid_comp[0] if valid_comp else None
        best_algo_name = best_entry["algorithm"] if best_entry else "Random Forest"

        if progress_cb:
            progress_cb("generating_summary", 85)
        # Grounded DS critique (LLM with deterministic fallback)
        ds_explanation = ""
        try:
            prompt_payload = [
                {
                    "rank": c["rank"],
                    "algorithm": c["algorithm"],
                    "score": c["score"],
                    "train_score": c["train_score"],
                    "overfit_gap": c["overfit_gap"],
                    "fit_time_ms": c["fit_time_ms"],
                    **({"accuracy": c["accuracy"], "precision": c["precision"], "recall": c["recall"]} if task_type == "classification" else {"rmse": c["rmse"], "mae": c["mae"]}),
                }
                for c in comparison
            ]
            prompt = f"""You are a Senior Data Scientist. Explain the multi-algorithm benchmark performance below.
Task: {task_type.upper()} on target '{req.target_column}' ({len(df_prep)} rows, {len(feature_cols)} features, {prep_folds}-fold CV).
Applied preprocessing: {cfg.model_dump()}
Algorithm Results ({'Weighted F1 %' if task_type == 'classification' else 'R² Score'}):
{json.dumps(prompt_payload, indent=2)}

Give a concise 3-4 bullet explanation grounded strictly in the numbers above:
- Which algorithm won and how much it outperformed the runner-up and baseline
- How different model families (linear/distance-based vs. decision tree/ensemble) performed on this dataset
- Speed vs. performance trade-offs and any overfitting risk (high overfit_gap)."""
            llm_res = invoke_llm([HumanMessage(content=prompt)], temperature=0.2, max_tokens=600)
            ds_explanation = llm_res["content"]
        except Exception:
            if best_entry:
                unit = "% F1" if task_type == "classification" else " R²"
                gap = best_entry.get("overfit_gap")
                gap_note = f" Overfit gap: {gap}." if gap is not None else ""
                ds_explanation = (
                    f"**Top Model (#1):** {best_algo_name} achieved **{best_entry['score']}{unit}** "
                    f"across {prep_folds}-fold cross-validation in **{best_entry.get('fit_time_ms', 0)} ms**.{gap_note}"
                )

        # Build cleaned CSV export (all prepared rows, with imputation + optional IQR outlier clipping, keeping readable units)
        df_export = df_prep.copy()
        for c in prep_num_cols:
            s_num = pd.to_numeric(df_export[c], errors="coerce").replace([np.inf, -np.inf], np.nan)
            if cfg.numeric_imputation == "mean":
                fill_val = s_num.mean()
            elif cfg.numeric_imputation == "most_frequent":
                mode_vals = s_num.mode(dropna=True)
                fill_val = mode_vals.iloc[0] if not mode_vals.empty else s_num.median()
            else:
                fill_val = s_num.median()
            if pd.notna(fill_val):
                s_num = s_num.fillna(fill_val)
            if cfg.outlier_strategy == "iqr_clip" and s_num.notna().sum() >= 4:
                q1, q3 = s_num.quantile(0.25), s_num.quantile(0.75)
                iqr = q3 - q1
                if iqr > 0:
                    s_num = s_num.clip(q1 - 1.5 * iqr, q3 + 1.5 * iqr)
            df_export[c] = s_num

        for c in prep_cat_cols:
            s_cat = df_export[c]
            if cfg.categorical_imputation == "constant_unknown":
                df_export[c] = s_cat.fillna("Unknown")
            else:
                mode_vals = s_cat.mode(dropna=True)
                fill_val = mode_vals.iloc[0] if not mode_vals.empty else "Unknown"
                df_export[c] = s_cat.fillna(fill_val)

        cleaned_csv = df_export.to_csv(index=False)

        return {
            "success": True,
            "task_type": task_type,
            "metric_label": "Weighted F1 (%)" if task_type == "classification" else "R² Score",
            "raw_rows": len(df_raw),
            "preprocessed_rows": len(df_prep),
            "rows_used": len(df_prep),
            "cleaned_rows": len(df_export),
            "features_used": feature_cols,
            "dropped_columns": drop_set,
            "cv_folds": prep_folds,
            "comparison": comparison,
            "best_model": best_entry,
            "ds_explanation": ds_explanation,
            "generated_python_code": _generate_pipeline_code(
                req.target_column, task_type, cfg, prep_num_cols, prep_cat_cols, best_algo_name
            ),
            "cleaned_csv": cleaned_csv,
        }
    except Exception as e:
        print("Benchmark Error:", traceback.format_exc())
        raise ValueError(str(e))


@router.post("/compare-algorithms")
def compare_algorithms(
    req: CompareAlgorithmsRequest,
    sync: bool = Query(default=False, description="Set true for legacy blocking execution"),
):
    if sync:
        try:
            return _execute_compare_algorithms(req)
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

    from job_queue import enqueue_task
    from worker import execute_compare_algorithms_job

    payload = req.model_dump()
    dispatch = enqueue_task(
        job_type="compare_algorithms",
        celery_task_name="dbsense.compare_algorithms",
        task_args=[payload],
        local_runner=execute_compare_algorithms_job,
        workspace_id=req.workspace_id or "default",
        meta={"target_column": req.target_column, "table_name": req.table_name},
    )
    job_id = dispatch["job_id"]
    return JSONResponse(
        status_code=202,
        content={
            "success": True,
            "async": True,
            "job_id": job_id,
            "status": dispatch["status"],
            "backend": dispatch["backend"],
            "status_url": f"/api/jobs/{job_id}",
            "stream_url": f"/api/jobs/{job_id}/stream",
        },
    )
