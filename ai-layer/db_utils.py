# [SHARED CORE FILE - TEAM COORDINATION REQUIRED]
# Used by BOTH DBSense Business and DBSense AI.
# STOP AND WARN YOUR TEAMMATES before modifying this file so no merge conflicts or breaking changes occur.
"""
Shared Database & Identifier Safety Helpers for DBSense AI Layer.
Provides workspace-isolated SQLite resolution, safe SQLAlchemy engine construction,
and strict table/column identifier validation to prevent SQL injection.
"""

import os
import re
from typing import Any, Dict, List, Optional
from urllib.parse import quote_plus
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
    user = quote_plus(str(cfg.get("username", ""))) if cfg.get("username") else ""
    password = quote_plus(str(cfg.get("password", ""))) if cfg.get("password") else ""

    if "://" in host:
        return create_engine(host)

    port = "5432" if "postgres" in db_type else "3306"
    if ":" in host:
        host, port = host.split(":", 1)

    driver = "postgresql+psycopg2" if "postgres" in db_type else "mysql+pymysql"
    return create_engine(f"{driver}://{user}:{password}@{host}:{port}/{dbname}")


def _build_mongo_url(cfg: Dict[str, Any]) -> str:
    host = str(cfg.get("host") or "mongodb://localhost:27017").strip()
    user = quote_plus(str(cfg.get("username") or "")) if cfg.get("username") else ""
    password = quote_plus(str(cfg.get("password") or "")) if cfg.get("password") else ""

    if not host.startswith("mongodb"):
        auth = f"{user}:{password}@" if user else ""
        return f"mongodb://{auth}{host}"
    if password and ("<db_password>" in host or "<password>" in host):
        host = host.replace("<db_password>", password).replace("<password>", password)
    elif user and "@" not in host:
        host = re.sub(r"^(mongodb(?:\+srv)?://)", rf"\1{user}:{password}@", host, flags=re.IGNORECASE)
    return host


def _load_mongo_dataframe(
    collection_name: str,
    columns: Optional[List[str]],
    db_config: Dict[str, Any],
    row_limit: int,
) -> pd.DataFrame:
    from pymongo import MongoClient

    mongo_url = _build_mongo_url(db_config)
    db_name = db_config.get("dbName") or "test"
    client = MongoClient(mongo_url, serverSelectionTimeoutMS=5000)
    try:
        mdb = client[db_name]
        docs = list(mdb[collection_name].find().limit(int(row_limit)))
        cleaned = []
        for doc in docs:
            row = {k: (str(v) if k == "_id" else v) for k, v in doc.items()}
            cleaned.append(row)
        df = pd.DataFrame(cleaned)
        if columns and not df.empty:
            keep = [c for c in columns if c in df.columns]
            if keep:
                df = df[keep]
        return df
    finally:
        client.close()


def load_dataframe_safely(
    table_name: Optional[str] = None,
    columns: Optional[List[str]] = None,
    data: Optional[List[Dict[str, Any]]] = None,
    db_config: Optional[Dict[str, Any]] = None,
    workspace_id: Optional[str] = None,
    row_limit: int = 50000,
) -> pd.DataFrame:
    """
    Load a DataFrame either from inline `data` or safely from SQL/MongoDB.
    """
    if table_name:
        cfg = db_config or {}
        db_type = str(cfg.get("dbType", "")).lower()
        host_val = str(cfg.get("host", "")).lower()
        if "mongo" in db_type or host_val.startswith("mongodb"):
            try:
                df = _load_mongo_dataframe(table_name, columns, cfg, row_limit)
                if not df.empty:
                    return df
            except Exception:
                if data:
                    return pd.DataFrame(data).head(row_limit)
                raise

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
