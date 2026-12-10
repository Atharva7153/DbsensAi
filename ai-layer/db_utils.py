"""
Shared Database & Identifier Safety Helpers for DBSense AI Layer.
Provides workspace-isolated SQLite resolution, safe SQLAlchemy engine construction,
and strict table/column identifier validation to prevent SQL injection.
"""

import os
import re
from typing import Any, Dict, List, Optional
import pandas as pd
from sqlalchemy import create_engine, inspect, text


def sanitize_workspace_id(raw: Optional[str]) -> str:
    if not raw or not isinstance(raw, str):
        return "default"
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "", raw.strip())
    if len(cleaned) < 3 or len(cleaned) > 64:
        return "default"
    return cleaned


def resolve_workspace_sqlite_path(workspace_id: Optional[str] = None, filename: Optional[str] = None) -> str:
    if filename and filename not in ("../backend/dbsense.db", "dbsense.db", ""):
        return filename
    ws = sanitize_workspace_id(workspace_id)
    base_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "../backend"))
    if ws == "default":
        return os.path.join(base_dir, "dbsense.db")
    ws_dir = os.path.join(base_dir, "workspaces", ws)
    os.makedirs(ws_dir, exist_ok=True)
    return os.path.join(ws_dir, "dbsense.db")


def build_engine_from_config(db_config: Optional[Dict[str, Any]] = None, workspace_id: Optional[str] = None):
    cfg = db_config or {}
    db_type = str(cfg.get("dbType", "sqlite")).lower()

    if "sqlite" in db_type:
        filename = resolve_workspace_sqlite_path(workspace_id, cfg.get("filename"))
        return create_engine(f"sqlite:///{filename}")

    host = str(cfg.get("host", "localhost"))
    dbname = str(cfg.get("dbName", ""))
    user = str(cfg.get("username", ""))
    password = str(cfg.get("password", ""))

    if "://" in host:
        return create_engine(host)

    port = "5432" if "postgres" in db_type else "3306"
    if ":" in host:
        host, port = host.split(":", 1)

    driver = "postgresql+psycopg2" if "postgres" in db_type else "mysql+pymysql"
    return create_engine(f"{driver}://{user}:{password}@{host}:{port}/{dbname}")


def load_dataframe_safely(
    table_name: Optional[str] = None,
    columns: Optional[List[str]] = None,
    data: Optional[List[Dict[str, Any]]] = None,
    db_config: Optional[Dict[str, Any]] = None,
    workspace_id: Optional[str] = None,
    row_limit: int = 50000,
) -> pd.DataFrame:
    """
    Load a DataFrame either from inline `data` or safely from SQL using SQLAlchemy inspector validation.
    """
    if table_name:
        engine = build_engine_from_config(db_config, workspace_id=workspace_id)
        try:
            inspector = inspect(engine)
            valid_tables = inspector.get_table_names()
            if table_name not in valid_tables:
                # Case-insensitive fallback match
                matched = next((t for t in valid_tables if t.lower() == table_name.lower()), None)
                if not matched:
                    if data:
                        df = pd.DataFrame(data)
                        return df.head(row_limit)
                    raise ValueError(f"Table '{table_name}' does not exist in database.")
                table_name = matched

            table_cols = [c["name"] for c in inspector.get_columns(table_name)]
            preparer = engine.dialect.identifier_preparer

            if columns:
                invalid_cols = [c for c in columns if c not in table_cols]
                if invalid_cols:
                    raise ValueError(f"Invalid column(s) requested: {invalid_cols}")
                selected_cols = columns
            else:
                selected_cols = table_cols

            if not selected_cols:
                return pd.DataFrame()

            cols_sql = ", ".join(preparer.quote_identifier(c) for c in selected_cols)
            table_sql = preparer.quote_identifier(table_name)
            query = text(f"SELECT {cols_sql} FROM {table_sql} LIMIT :row_limit")

            with engine.connect() as conn:
                result = conn.execute(query, {"row_limit": int(row_limit)})
                rows = result.fetchall()
                return pd.DataFrame(rows, columns=selected_cols)
        finally:
            engine.dispose()

    if data:
        df = pd.DataFrame(data)
        if columns:
            keep = [c for c in columns if c in df.columns]
            if keep:
                df = df[keep]
        return df.head(row_limit)

    raise ValueError("No data or valid table_name provided.")
