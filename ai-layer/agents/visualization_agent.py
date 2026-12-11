"""
Visualization Agent for DBSense AI
Responsible for creating visualizations, Mermaid diagrams, and dashboards.
"""

import re

_MERMAID_HEADERS = (
    "flowchart",
    "graph",
    "erdiagram",
    "sequencediagram",
    "classdiagram",
    "statediagram",
    "pie",
    "gitgraph",
    "mindmap",
)
_RESERVED_IDS = {"end", "subgraph", "graph", "flowchart", "style", "class", "click", "call", "linkstyle"}


class VisualizationAgent:
    """
    Generates chart configurations, syntactically validated Mermaid diagrams,
    and dashboard layouts for analysis results.
    """

    def __init__(self):
        """Initialize the visualization agent."""
        self.charts = []
        self.mermaid_diagrams = {}
        self.dashboard_config = {}

    @staticmethod
    def sanitize_identifier(name: str, fallback: str = "node") -> str:
        """Convert arbitrary table/column text into a valid Mermaid identifier."""
        cleaned = re.sub(r"[^a-zA-Z0-9_]", "_", str(name or "").strip())
        cleaned = re.sub(r"_+", "_", cleaned).strip("_")
        if not cleaned or cleaned[0].isdigit():
            cleaned = f"{fallback}_{cleaned}" if cleaned else fallback
        if cleaned.lower() in _RESERVED_IDS:
            cleaned = f"n_{cleaned}"
        return cleaned

    @staticmethod
    def quote_label(text: str, max_len: int = 80) -> str:
        """Sanitize and quote a Mermaid label containing special characters."""
        s = re.sub(r"<br\s*/?>", " ", str(text or ""), flags=re.IGNORECASE)
        s = re.sub(r"[\r\n]+", " ", s)
        s = s.replace('"', "'").replace("`", "").strip()
        if len(s) > max_len:
            s = s[: max_len - 3].rstrip() + "..."
        return f'"{s}"'

    @classmethod
    def sanitize_mermaid_code(cls, raw_code: str) -> str:
        """
        Strip markdown code fences/prose and quote unsafe unquoted labels
        so output adheres to Mermaid v11 syntax rules.
        """
        if not raw_code or not isinstance(raw_code, str):
            return ""

        text = raw_code.strip()
        fence_match = re.search(r"```(?:mermaid)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
        if fence_match:
            text = fence_match.group(1).strip()

        lines = [ln.rstrip() for ln in text.splitlines() if ln.strip()]
        # Trim leading/trailing non-Mermaid prose or orphan backticks
        start_idx = 0
        for i, ln in enumerate(lines):
            first_tok = ln.strip().split()[0].lower() if ln.strip().split() else ""
            if any(first_tok.startswith(h) for h in _MERMAID_HEADERS):
                start_idx = i
                break
        lines = lines[start_idx:]
        if not lines:
            return ""

        header_low = lines[0].strip().lower()
        sanitized_lines = [lines[0].strip()]

        if header_low.startswith(("flowchart", "graph")):
            if len(header_low.split()) == 1:
                sanitized_lines[0] = "flowchart TD"
            for ln in lines[1:]:
                s = ln.strip()
                if not s or s.startswith("`") or s.lower().startswith(("note:", "explanation:")):
                    continue
                # Avoid reserved node ID `end` when defining nodes like end[...] -> n_end[...]
                s = re.sub(r"\bend\s*(\[|\(|\{)", r"n_end\1", s)
                # Ensure unquoted square labels containing special characters get quoted: id[Label (x)] -> id["Label (x)"]
                s = re.sub(
                    r'(\b[A-Za-z_][A-Za-z0-9_]*)\[([^"\[\]\n][^\]\n]*)\]',
                    lambda m: f'{m.group(1)}[{cls.quote_label(m.group(2))}]',
                    s,
                )
                sanitized_lines.append(s)
        else:
            for ln in lines[1:]:
                if ln.strip().startswith("`"):
                    continue
                sanitized_lines.append(ln)

        return "\n".join(sanitized_lines).strip()

    @staticmethod
    def _extract_tables(schema):
        raw = (schema or {}).get("tables", {})
        if isinstance(raw, dict):
            return list(raw.values())
        if isinstance(raw, list):
            return raw
        return []

    def generate_mermaid_er_diagram(self, schema, relationships) -> str:
        """Generate a valid Mermaid v11 erDiagram from extracted schema & relationships."""
        tables = self._extract_tables(schema)
        if not tables:
            return ""

        lines = ["erDiagram"]
        used_entities = {}
        for t in tables[:12]:
            t_name = str(t.get("name", "Table"))
            ent_id = self.sanitize_identifier(t_name, fallback="T")
            used_entities[t_name] = ent_id
            lines.append(f"    {ent_id} {{")
            cols = t.get("columns", [])
            if isinstance(cols, dict):
                cols = [{"name": k, "type": str(v)} for k, v in cols.items()]
            for col in (cols or [])[:12]:
                if isinstance(col, dict):
                    c_name = self.sanitize_identifier(col.get("name", "col"), fallback="c")
                    raw_type = str(col.get("type") or "TEXT").split("(")[0].strip()
                    c_type = self.sanitize_identifier(raw_type or "TEXT", fallback="TEXT")
                    key_tag = " PK" if col.get("pk") else (" FK" if col.get("fk") else "")
                else:
                    c_name = self.sanitize_identifier(str(col), fallback="c")
                    c_type = "TEXT"
                    key_tag = ""
                lines.append(f"        {c_type} {c_name}{key_tag}")
            lines.append("    }")

        for rel in (relationships or [])[:25]:
            f_tbl = rel.get("from_table") or rel.get("fromTable")
            t_tbl = rel.get("to_table") or rel.get("toTable")
            if not f_tbl or not t_tbl:
                continue
            f_id = used_entities.get(f_tbl) or self.sanitize_identifier(f_tbl, fallback="T")
            t_id = used_entities.get(t_tbl) or self.sanitize_identifier(t_tbl, fallback="T")
            col_lbl = rel.get("from_column") or rel.get("fromColumn") or "relates_to"
            lines.append(f"    {f_id} }}o--|| {t_id} : {self.quote_label(col_lbl, max_len=40)}")

        return "\n".join(lines)

    def generate_mermaid_relationship_flowchart(self, schema, relationships) -> str:
        """Generate a valid Mermaid v11 flowchart LR of tables & relationships."""
        tables = self._extract_tables(schema)
        if not tables and not relationships:
            return ""

        lines = ["flowchart LR"]
        id_map = {}
        for t in tables[:15]:
            t_name = str(t.get("name", "Table"))
            tid = self.sanitize_identifier(t_name, fallback="tbl")
            id_map[t_name] = tid
            row_ct = t.get("row_count", t.get("records", ""))
            lbl = f"{t_name} ({row_ct} rows)" if row_ct != "" else t_name
            lines.append(f"    {tid}[{self.quote_label(lbl)}]")

        for rel in (relationships or [])[:25]:
            f_tbl = rel.get("from_table") or rel.get("fromTable")
            t_tbl = rel.get("to_table") or rel.get("toTable")
            if not f_tbl or not t_tbl:
                continue
            f_id = id_map.get(f_tbl) or self.sanitize_identifier(f_tbl, fallback="tbl")
            t_id = id_map.get(t_tbl) or self.sanitize_identifier(t_tbl, fallback="tbl")
            edge_lbl = rel.get("from_column") or rel.get("fromColumn") or rel.get("type") or "links"
            lines.append(f"    {f_id} -->|{self.quote_label(edge_lbl, max_len=36)}| {t_id}")

        return "\n".join(lines)

    def generate_chart_configs(self, analysis_results):
        """
        Generate chart configurations & Mermaid diagrams for analysis results.

        Args:
            analysis_results: Results from analysis

        Returns:
            list: Chart configurations (Recharts compatible)
        """
        schema = analysis_results.get("schema", {})
        quality = analysis_results.get("quality", {}).get("tables", {})
        raw_rels = analysis_results.get("relationships", [])
        relationships = raw_rels if isinstance(raw_rels, list) else raw_rels.get("relationships", [])
        anomalies = analysis_results.get("quality", {}).get("anomalies", [])

        self.charts = [
            self.create_quality_chart(quality),
            self.create_relationship_diagram(relationships),
            self.create_anomaly_visualizations(anomalies),
        ]
        self.mermaid_diagrams = {
            "er_diagram": self.generate_mermaid_er_diagram(schema, relationships),
            "relationship_flowchart": self.generate_mermaid_relationship_flowchart(schema, relationships),
        }
        return self.charts
    
    def create_quality_chart(self, quality_metrics):
        """Create data quality visualization."""
        return {
            "id": "chart_quality_bar",
            "type": "bar",
            "title": "Data Quality by Table",
            "data": [
                {"name": table, "quality": metrics["score"]}
                for table, metrics in quality_metrics.items()
            ],
        }
    
    def create_relationship_diagram(self, relationships):
        """Create entity relationship diagram."""
        return {
            "id": "chart_rel_diagram",
            "type": "graph",
            "title": "Entity Relationships",
            "nodes": sorted({item["from_table"] for item in relationships} | {item["to_table"] for item in relationships}),
            "edges": relationships,
        }
    
    def create_anomaly_visualizations(self, anomalies):
        """Create visualizations for detected anomalies."""
        return {
            "id": "chart_anomalies_list",
            "type": "list",
            "title": "Detected Anomalies",
            "data": anomalies,
        }
    
    def build_dashboard_layout(self, all_charts):
        """Build optimal dashboard layout with all charts and Mermaid diagrams."""
        self.dashboard_config = {
            "layout": "responsive-grid",
            "columns": 2,
            "charts": all_charts,
            "mermaid_diagrams": self.mermaid_diagrams,
        }
        return self.dashboard_config
    
    def optimize_for_performance(self):
        """Optimize visualizations for browser performance."""
        return {"max_points_per_chart": 500, "lazy_render": True}
    
    def generate_export_formats(self, format='json'):
        """Generate visualizations in different export formats."""
        if format != "json":
            raise ValueError("Only json export is available in the prototype")
        return {"charts": self.charts, "dashboard": self.dashboard_config}
