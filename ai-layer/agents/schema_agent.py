"""
Schema Agent for DBSense AI
Responsible for extracting and analyzing database schema.
"""

import re
from urllib.parse import quote_plus
from sqlalchemy import create_engine, inspect, text
from db_utils import resolve_workspace_sqlite_path


class SchemaAgent:
    """
    Analyzes database schema structure using SQLAlchemy (and optional MongoDB).
    Extracts table definitions, columns, constraints, and data types.
    """

    def __init__(self):
        self.schema_data = {}
        self.database_connection = {}

    def _build_connection_string(self, config):
        db_type = str(config.get("dbType", "postgresql")).lower()
        host = str(config.get("host", "localhost"))
        db_name = str(config.get("dbName", ""))
        user = quote_plus(str(config.get("username", ""))) if config.get("username") else ""
        password = quote_plus(str(config.get("password", ""))) if config.get("password") else ""
        filename = str(config.get("filename", ""))
        workspace_id = config.get("workspaceId")

        if "sqlite" in db_type:
            resolved = resolve_workspace_sqlite_path(workspace_id, filename)
            return f"sqlite:///{resolved}"

        if "://" in host:
            return host

        port = "5432" if "postgres" in db_type else "3306"
        if ":" in host:
            host, port = host.split(":", 1)

        driver = "postgresql+psycopg2" if "postgres" in db_type else "mysql+pymysql"
        return f"{driver}://{user}:{password}@{host}:{port}/{db_name}"

    def _extract_mongo_schema(self, config):
        try:
            from pymongo import MongoClient
        except ImportError as exc:
            raise RuntimeError("pymongo is required for MongoDB schema extraction in the AI layer.") from exc

        host = str(config.get("host") or "mongodb://localhost:27017").strip()
        db_name = config.get("dbName") or "test"
        username = quote_plus(str(config.get("username") or "")) if config.get("username") else ""
        password = quote_plus(str(config.get("password") or "")) if config.get("password") else ""

        if not host.startswith("mongodb"):
            auth = f"{username}:{password}@" if username else ""
            mongo_url = f"mongodb://{auth}{host}"
        else:
            mongo_url = host
            if password and ("<db_password>" in mongo_url or "<password>" in mongo_url):
                mongo_url = mongo_url.replace("<db_password>", password).replace("<password>", password)
            elif username and "@" not in mongo_url:
                mongo_url = re.sub(r"^(mongodb(?:\+srv)?://)", rf"\1{username}:{password}@", mongo_url, flags=re.IGNORECASE)

        client = MongoClient(mongo_url, serverSelectionTimeoutMS=5000)
        try:
            mdb = client[db_name]
            collections = mdb.list_collection_names()
            tables = []
            for coll_name in collections:
                row_count = mdb[coll_name].count_documents({})
                sample_docs = list(mdb[coll_name].find().limit(10))
                sample_rows = []
                for doc in sample_docs:
                    clean_doc = {}
                    for k, v in doc.items():
                        clean_doc[k] = str(v) if k == "_id" else v
                    sample_rows.append(clean_doc)

                columns = []
                if sample_rows:
                    for k, v in sample_rows[0].items():
                        col_type = "VARCHAR"
                        if isinstance(v, bool):
                            col_type = "BOOLEAN"
                        elif isinstance(v, int):
                            col_type = "INT"
                        elif isinstance(v, float):
                            col_type = "FLOAT"
                        elif isinstance(v, (dict, list)):
                            col_type = "JSON"
                        columns.append({"name": k, "type": col_type, "nullable": True, "pk": k == "_id"})

                tables.append({
                    "name": coll_name,
                    "columns": columns,
                    "primary_key": "_id",
                    "foreign_keys": [],
                    "row_count": row_count,
                    "sample_rows": sample_rows,
                    "size": "mongodb",
                })

            self.schema_data = {
                "tables": {t["name"]: t for t in tables},
                "table_count": len(tables),
                "column_count": sum(len(t.get("columns", [])) for t in tables),
                "constraints": [],
                "indexes": [],
                "source": f"{db_name} (MongoDB)",
                "connection_string": "",
            }
            return self.schema_data
        finally:
            client.close()

    def extract_schema(self, database_connection):
        """Extract complete database schema without silent fake fallbacks."""
        self.database_connection = database_connection or {}

        if "tables" in self.database_connection and self.database_connection["tables"]:
            return self._extract_from_payload(self.database_connection)

        db_type = str(self.database_connection.get("dbType", "")).lower()
        if "mongo" in db_type:
            return self._extract_mongo_schema(self.database_connection)

        conn_string = self._build_connection_string(self.database_connection)
        connect_args = {"connect_timeout": 5} if ("postgres" in db_type or "mysql" in db_type) else {}

        engine = create_engine(conn_string, connect_args=connect_args)
        try:
            inspector = inspect(engine)
            preparer = engine.dialect.identifier_preparer
            table_names = [t for t in inspector.get_table_names() if not t.startswith("sqlite_")]

            tables = []
            constraints = []
            for t_name in table_names:
                columns = []
                for col in inspector.get_columns(t_name):
                    columns.append({
                        "name": col["name"],
                        "type": str(col["type"]),
                        "nullable": col.get("nullable", True),
                    })

                pk_constraint = inspector.get_pk_constraint(t_name) or {}
                pk_cols = pk_constraint.get("constrained_columns") or []
                fks = inspector.get_foreign_keys(t_name) or []

                quoted_table = preparer.quote_identifier(t_name)
                row_count = 0
                sample_rows = []
                with engine.connect() as conn:
                    count_res = conn.execute(text(f"SELECT COUNT(*) FROM {quoted_table}")).scalar()
                    if count_res is not None:
                        row_count = int(count_res)
                    sample_res = conn.execute(text(f"SELECT * FROM {quoted_table} LIMIT 10"))
                    col_keys = list(sample_res.keys())
                    sample_rows = [dict(zip(col_keys, row)) for row in sample_res.fetchall()]

                for pk_col in pk_cols:
                    constraints.append({"table": t_name, "type": "PRIMARY KEY", "column": pk_col})

                tables.append({
                    "name": t_name,
                    "columns": columns,
                    "primary_key": pk_cols[0] if pk_cols else None,
                    "foreign_keys": [
                        {
                            "column": fk["constrained_columns"][0],
                            "references_table": fk["referred_table"],
                            "references_column": fk["referred_columns"][0],
                        }
                        for fk in fks
                        if fk.get("constrained_columns") and fk.get("referred_columns")
                    ],
                    "row_count": row_count,
                    "sample_rows": sample_rows,
                    "size": "unknown",
                })

            self.schema_data = {
                "tables": {t["name"]: t for t in tables},
                "table_count": len(tables),
                "column_count": sum(len(t.get("columns", [])) for t in tables),
                "constraints": constraints,
                "indexes": [],
                "source": self.database_connection.get("name", "Database"),
                "connection_string": conn_string,
            }
            return self.schema_data
        finally:
            engine.dispose()

    def _extract_from_payload(self, payload):
        tables = payload.get("tables", [])
        table_dict = {t["name"]: t for t in tables} if isinstance(tables, list) else tables
        self.schema_data = {
            "tables": table_dict,
            "table_count": len(table_dict),
            "column_count": sum(len(table.get("columns", [])) for table in table_dict.values()),
            "constraints": payload.get("constraints", []),
            "indexes": payload.get("indexes", []),
            "source": payload.get("name", "Payload Database"),
        }
        return self.schema_data
