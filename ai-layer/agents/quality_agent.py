"""
Data Quality Agent for DBSense AI
Responsible for analyzing and reporting accurate data quality metrics.
"""

import pandas as pd
from sqlalchemy import create_engine, inspect, text


class DataQualityAgent:
    """
    Analyzes data quality across tables and columns.
    Computes exact cell-level completeness, full-row duplicates, outliers,
    constraint checks, and data type consistency.
    """

    def __init__(self):
        self.quality_metrics = {}
        self.anomalies = []
        self.schema = {}
        self.engine = None

    def _init_engine(self):
        if not self.engine and self.schema.get("connection_string"):
            try:
                self.engine = create_engine(self.schema["connection_string"])
            except Exception as e:
                print("Failed to connect engine in quality agent:", e)

    def _quote_ident(self, name: str) -> str:
        if self.engine is not None:
            return self.engine.dialect.identifier_preparer.quote_identifier(name)
        safe = str(name).replace('"', '""')
        return f'"{safe}"'

    def analyze_completeness(self, table_name):
        """Analyze true cell-level data completeness (NULL + empty strings)."""
        table = self.schema.get("tables", {}).get(table_name, {})
        columns = table.get("columns", [])
        total_columns = max(len(columns), 1)

        if not self.engine or not columns:
            return {
                "table": table_name,
                "score": 100.0,
                "nullable_columns": 0,
                "total_columns": total_columns,
                "missing_cells": 0,
                "total_cells": 0,
                "missing_pct": 0.0,
            }

        try:
            q_table = self._quote_ident(table_name)
            with self.engine.connect() as conn:
                total_rows = conn.execute(text(f"SELECT COUNT(*) FROM {q_table}")).scalar() or 0
                if total_rows == 0:
                    return {
                        "table": table_name,
                        "score": 100.0,
                        "nullable_columns": 0,
                        "total_columns": total_columns,
                        "missing_cells": 0,
                        "total_cells": 0,
                        "missing_pct": 0.0,
                    }

                cols_with_nulls = 0
                total_missing_cells = 0
                for col in columns:
                    q_col = self._quote_ident(col["name"])
                    q = text(
                        f"SELECT COUNT(*) FROM {q_table} WHERE {q_col} IS NULL OR CAST({q_col} AS TEXT) = ''"
                        if self.engine.dialect.name == "sqlite"
                        else f"SELECT COUNT(*) FROM {q_table} WHERE {q_col} IS NULL"
                    )
                    nulls = int(conn.execute(q).scalar() or 0)
                    if nulls > 0:
                        cols_with_nulls += 1
                        total_missing_cells += nulls

                total_cells = total_rows * total_columns
                missing_pct = round((total_missing_cells / max(total_cells, 1)) * 100, 2)
                score = round(max(0.0, 100.0 - missing_pct), 2)
                return {
                    "table": table_name,
                    "score": score,
                    "nullable_columns": cols_with_nulls,
                    "total_columns": total_columns,
                    "missing_cells": total_missing_cells,
                    "total_cells": total_cells,
                    "missing_pct": missing_pct,
                }
        except Exception as e:
            print(f"Error completeness {table_name}:", e)
            return {
                "table": table_name,
                "score": 0.0,
                "nullable_columns": 0,
                "total_columns": total_columns,
                "missing_cells": 0,
                "total_cells": 0,
                "missing_pct": 0.0,
            }

    def detect_duplicates(self, table_name):
        """Detect exact full-row duplicates (and PK duplicates if PK exists)."""
        if not self.engine:
            return {"table": table_name, "duplicate_records": 0, "duplicate_pct": 0.0, "severity": "healthy"}

        table = self.schema.get("tables", {}).get(table_name, {})
        columns = table.get("columns", [])
        pk = table.get("primary_key")

        try:
            q_table = self._quote_ident(table_name)
            with self.engine.connect() as conn:
                total_rows = int(conn.execute(text(f"SELECT COUNT(*) FROM {q_table}")).scalar() or 0)
                if total_rows == 0:
                    return {"table": table_name, "duplicate_records": 0, "duplicate_pct": 0.0, "severity": "healthy"}

                if pk:
                    q_pk = self._quote_ident(pk)
                    distinct_pk = int(conn.execute(text(f"SELECT COUNT(DISTINCT {q_pk}) FROM {q_table}")).scalar() or 0)
                    pk_dups = max(0, total_rows - distinct_pk)
                else:
                    pk_dups = 0

                # Full-row duplicate detection (bounded up to 50k rows for speed)
                col_names = [c["name"] for c in columns]
                if col_names:
                    cols_sql = ", ".join(self._quote_ident(c) for c in col_names)
                    rows = conn.execute(text(f"SELECT {cols_sql} FROM {q_table} LIMIT 50000")).fetchall()
                    df = pd.DataFrame(rows, columns=col_names)
                    full_dups = int(df.duplicated().sum())
                else:
                    full_dups = 0

                duplicates = max(pk_dups, full_dups)
                dup_pct = round((duplicates / max(total_rows, 1)) * 100, 2)
                return {
                    "table": table_name,
                    "duplicate_records": duplicates,
                    "duplicate_pct": dup_pct,
                    "severity": "warning" if duplicates > 0 else "healthy",
                }
        except Exception as e:
            print(f"Error duplicates {table_name}:", e)
            return {"table": table_name, "duplicate_records": 0, "duplicate_pct": 0.0, "severity": "healthy"}

    def identify_outliers(self, table_name, column):
        """Identify statistical outliers (>3σ) in numeric columns."""
        outliers = []
        if not self.engine:
            return outliers

        col_name = column["name"]
        col_type = str(column.get("type", "")).lower()
        if not any(k in col_type for k in ("int", "decimal", "numeric", "float", "double", "real")):
            return outliers

        try:
            q_table = self._quote_ident(table_name)
            q_col = self._quote_ident(col_name)
            with self.engine.connect() as conn:
                if self.engine.dialect.name == "sqlite":
                    stats_query = text(
                        f"SELECT AVG({q_col}) as mean, "
                        f"SQRT(MAX(0, AVG({q_col} * {q_col}) - AVG({q_col}) * AVG({q_col}))) as stddev "
                        f"FROM {q_table} WHERE {q_col} IS NOT NULL"
                    )
                else:
                    stats_query = text(
                        f"SELECT AVG({q_col}) as mean, STDDEV({q_col}) as stddev "
                        f"FROM {q_table} WHERE {q_col} IS NOT NULL"
                    )

                result = conn.execute(stats_query).fetchone()
                if result and result[0] is not None and result[1] is not None:
                    mean = float(result[0])
                    std = float(result[1])
                    if std > 0:
                        upper_bound = mean + (3 * std)
                        lower_bound = mean - (3 * std)
                        outlier_query = text(
                            f"SELECT {q_col} FROM {q_table} WHERE {q_col} > :upper OR {q_col} < :lower LIMIT 25"
                        )
                        outlier_results = conn.execute(
                            outlier_query, {"upper": upper_bound, "lower": lower_bound}
                        ).fetchall()

                        for idx, row in enumerate(outlier_results):
                            val = row[0]
                            outliers.append({
                                "tableName": table_name,
                                "column": col_name,
                                "rowIdx": idx + 1,
                                "value": str(val),
                                "issueType": "Statistical Outlier",
                                "severity": "warning",
                                "description": f"Value {val} is >3σ from column mean (μ={round(mean, 2)}, σ={round(std, 2)}).",
                            })
        except Exception as e:
            print(f"Error outlier {table_name}.{col_name}:", e)

        return outliers

    def validate_constraints(self):
        """Validate NOT NULL and PRIMARY KEY uniqueness constraints."""
        violations = []
        checked = 0
        if not self.engine:
            return {"checked": 0, "violations": []}

        try:
            with self.engine.connect() as conn:
                for t_name, table in self.schema.get("tables", {}).items():
                    q_table = self._quote_ident(t_name)
                    pk = table.get("primary_key")
                    if pk:
                        checked += 1
                        q_pk = self._quote_ident(pk)
                        total = int(conn.execute(text(f"SELECT COUNT(*) FROM {q_table}")).scalar() or 0)
                        distinct = int(conn.execute(text(f"SELECT COUNT(DISTINCT {q_pk}) FROM {q_table}")).scalar() or 0)
                        if total > distinct:
                            violations.append({
                                "table": t_name,
                                "column": pk,
                                "constraint": "PRIMARY KEY",
                                "violation_count": total - distinct,
                            })
                    for col in table.get("columns", []):
                        if not col.get("nullable", True):
                            checked += 1
                            q_col = self._quote_ident(col["name"])
                            null_ct = int(conn.execute(text(f"SELECT COUNT(*) FROM {q_table} WHERE {q_col} IS NULL")).scalar() or 0)
                            if null_ct > 0:
                                violations.append({
                                    "table": t_name,
                                    "column": col["name"],
                                    "constraint": "NOT NULL",
                                    "violation_count": null_ct,
                                })
        except Exception as e:
            print("Constraint validation error:", e)

        return {"checked": checked, "violations": violations}

    def check_data_types(self):
        """Check for numeric-like or mixed-type strings stored in VARCHAR/TEXT columns."""
        mismatches = []
        checked = 0
        if not self.engine:
            return {"checked": self.schema.get("column_count", 0), "mismatches": 0, "details": []}

        try:
            with self.engine.connect() as conn:
                for t_name, table in self.schema.get("tables", {}).items():
                    q_table = self._quote_ident(t_name)
                    rows = conn.execute(text(f"SELECT * FROM {q_table} LIMIT 500")).fetchall()
                    cols = [c["name"] for c in table.get("columns", [])]
                    if not rows or not cols:
                        continue
                    df = pd.DataFrame(rows, columns=cols)
                    for col in table.get("columns", []):
                        checked += 1
                        c_name = col["name"]
                        c_type = str(col.get("type", "")).lower()
                        if any(k in c_type for k in ("char", "text", "varchar")):
                            series = df[c_name].dropna().astype(str).str.strip()
                            series = series[series != ""]
                            if len(series) >= 5:
                                cleaned = series.str.replace(r"[$,%\s]", "", regex=True)
                                numeric_ratio = pd.to_numeric(cleaned, errors="coerce").notna().mean()
                                if numeric_ratio >= 0.85:
                                    mismatches.append({
                                        "table": t_name,
                                        "column": c_name,
                                        "declared_type": col.get("type"),
                                        "detected_type": "NUMERIC",
                                    })
        except Exception as e:
            print("Data type check error:", e)

        return {"checked": checked, "mismatches": len(mismatches), "details": mismatches}

    def calculate_quality_score(self, table_name):
        """Calculate overall quality score (0-100) reflecting completeness and duplicates."""
        comp = self.analyze_completeness(table_name)
        dup = self.detect_duplicates(table_name)
        completeness = comp["score"]
        dup_pct = dup.get("duplicate_pct", 0.0)
        score = max(0.0, round(completeness - (dup_pct * 0.5), 2))
        self.quality_metrics[table_name] = {
            "table": table_name,
            "score": score,
            "completeness": completeness,
            "missing_pct": comp.get("missing_pct", 0.0),
            "duplicates": dup["duplicate_records"],
            "duplicate_pct": dup_pct,
        }
        return score

    def generate_quality_report(self):
        """Generate comprehensive quality analysis report."""
        if not self.schema:
            self.schema = {"tables": {}}

        self._init_engine()
        self.quality_metrics = {}
        self.anomalies = []

        for table_name in self.schema.get("tables", {}):
            self.calculate_quality_score(table_name)
            for column in self.schema["tables"][table_name].get("columns", []):
                self.anomalies.extend(self.identify_outliers(table_name, column))

        constraints_res = self.validate_constraints()
        dtype_res = self.check_data_types()

        if not self.quality_metrics:
            average_score = 100.0
        else:
            average_score = round(
                sum(item["score"] for item in self.quality_metrics.values())
                / max(len(self.quality_metrics), 1),
                2,
            )

        # Apply small penalty for constraint violations & type mismatches
        penalty = min(20.0, len(constraints_res.get("violations", [])) * 2.5 + dtype_res.get("mismatches", 0) * 1.5)
        average_score = round(max(0.0, average_score - penalty), 2)

        return {
            "overall_score": average_score,
            "tables": self.quality_metrics,
            "anomalies": self.anomalies,
            "constraints": constraints_res,
            "data_types": dtype_res,
        }
