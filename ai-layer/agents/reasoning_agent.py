"""
Reasoning Agent for DBSense AI
Generates insights, recommendations, and business implications using shared llm_factory
and RAG retrieval context.
"""

import json
from langchain_core.messages import HumanMessage
from llm_factory import invoke_llm


class ReasoningAgent:
    """
    Synthesizes schema, relationship, quality, and RAG context into actionable insights.
    """

    def __init__(self, llm_model=None, rag_agent=None):
        self.rag_agent = rag_agent
        self.insights = []
        self.recommendations = []
        self.business_implications = []

    def analyze_data_patterns(self, data_stats):
        patterns = []
        quality = data_stats.get("quality", {})
        overall_score = quality.get("overall_score", 100)
        if overall_score < 95:
            patterns.append({
                "title": "Data quality needs attention",
                "description": f"Overall quality score is {overall_score}%.",
                "confidence": 89,
                "severity": "warning" if overall_score >= 75 else "high",
                "category": "quality",
            })

        for t_name, t_metrics in (quality.get("tables") or {}).items():
            dups = t_metrics.get("duplicates", 0)
            if dups > 0:
                patterns.append({
                    "title": f"Duplicate records in {t_name}",
                    "description": f"Detected {dups} duplicate rows ({t_metrics.get('duplicate_pct', 0)}%).",
                    "confidence": 95,
                    "severity": "warning",
                    "category": "hygiene",
                })

        rel_count = (data_stats.get("relationships") or {}).get("relationship_count", 0)
        if rel_count > 0:
            patterns.append({
                "title": "Connected entity graph detected",
                "description": f"{rel_count} foreign-key/inferred relationships support cross-table joins.",
                "confidence": 94,
                "severity": "info",
                "category": "schema",
            })
        return patterns

    def generate_anomaly_insights(self, anomalies):
        results = []
        for item in anomalies or []:
            table_name = item.get("tableName") or item.get("table") or "Dataset"
            col_name = item.get("column") or "value"
            issue_type = item.get("issueType") or item.get("rule") or "Anomaly"
            desc = item.get("description") or f"{item.get('count', 1)} records matched {issue_type}."
            results.append({
                "title": f"{issue_type} in {table_name}.{col_name}",
                "description": desc,
                "confidence": 92,
                "severity": item.get("severity", "warning"),
                "category": "anomaly",
                "affectedTable": table_name,
            })
        return results

    def _extract_schema_overview(self, schema_obj):
        tables_raw = (schema_obj or {}).get("tables", {})
        if isinstance(tables_raw, dict):
            iterable = tables_raw.values()
        elif isinstance(tables_raw, list):
            iterable = tables_raw
        else:
            iterable = []

        schema_overview = []
        for table in iterable:
            t_name = table.get("name", "Unknown")
            raw_cols = table.get("columns", [])
            if isinstance(raw_cols, list):
                cols = [c.get("name", str(c)) if isinstance(c, dict) else str(c) for c in raw_cols[:6]]
            elif isinstance(raw_cols, dict):
                cols = list(raw_cols.keys())[:6]
            else:
                cols = []
            row_ct = table.get("row_count", table.get("records", 0))
            schema_overview.append(f"{t_name} [{row_ct} rows] ({', '.join(cols)})")
        return "; ".join(schema_overview)

    def _generate_dynamic_content(self, data_stats):
        try:
            anomalies_str = json.dumps(data_stats.get("quality", {}).get("anomalies", [])[:5])
            rel_count = data_stats.get("relationships", {}).get("relationship_count", 0)
            score = data_stats.get("quality", {}).get("overall_score", 100)
            schema_str = self._extract_schema_overview(data_stats.get("schema", {}))
            kpis_str = json.dumps(data_stats.get("kpis", []))

            rag_context = ""
            if self.rag_agent is not None:
                try:
                    chunks, _ = self.rag_agent.query_knowledge_base("schema quality relationships anomalies", top_k=4)
                    if chunks:
                        rag_context = "\n- Vector Context: " + " | ".join(c["content"][:180] for c in chunks)
                except Exception:
                    pass

            prompt = f"""You are an expert Data Scientist and Database Architect.
Analyze these database metrics, schema, and computed KPIs to return strictly valid JSON with actionable recommendations and grounded business/technical implications.

Context:
- Schema Overview: {schema_str}
- Quality Score: {score}%
- Relationships Discovered: {rel_count}
- Top Anomalies/Outliers: {anomalies_str}
- Computed KPIs: {kpis_str}{rag_context}

Do NOT invent tables, columns, or percentages not present above.
Output strictly valid JSON:
{{
  "recommendations": ["Action 1", "Action 2"],
  "business_implications": ["Insight Title: Grounded explanation 1", "Insight Title: Grounded explanation 2"]
}}"""

            res = invoke_llm([HumanMessage(content=prompt)], temperature=0.2, max_tokens=900)
            content = res["content"]
            if "```json" in content:
                content = content.split("```json")[1].split("```")[0].strip()
            elif "```" in content:
                content = content.split("```")[1].strip()

            parsed = json.loads(content)
            self.recommendations = parsed.get("recommendations", [])
            self.business_implications = parsed.get("business_implications", [])
        except Exception as e:
            print("Failed to generate dynamic insights:", e)
            self.recommendations = [
                "Review flagged outliers and missing-value columns before training downstream ML models."
            ]
            self.business_implications = [
                f"Data Integrity Baseline: Overall dataset quality scored {data_stats.get('quality', {}).get('overall_score', 100)}%."
            ]

    def generate_comprehensive_report(self, data_stats=None):
        if data_stats:
            self._generate_dynamic_content(data_stats)

        business_insights = []
        for i, impl in enumerate(self.business_implications):
            if ":" in impl:
                title, desc = impl.split(":", 1)
                title, desc = title.strip(), desc.strip()
            else:
                title = f"Dataset Insight #{i + 1}"
                desc = str(impl).strip()

            business_insights.append({
                "title": title,
                "description": desc,
                "confidence": 90,
                "severity": "info",
                "category": "business",
            })

        combined_insights = self.insights + business_insights
        return {
            "insights": combined_insights,
            "recommendations": self.recommendations,
            "business_implications": self.business_implications,
            "summary": {
                "total_insights": len(combined_insights),
                "critical": sum(1 for item in combined_insights if item.get("severity") == "high"),
            },
        }
