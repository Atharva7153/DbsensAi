"""
RAG Knowledge Agent for DBSense AI
Responsible for building and querying a workspace-isolated ChromaDB vector index
with rich schema, relationship, sample distribution, and quality metadata.
"""

import os
import re
import time
from langchain_chroma import Chroma
from langchain_community.embeddings import FastEmbedEmbeddings
from langchain_core.documents import Document

_EMBEDDINGS_SINGLETON = None
_VECTOR_STORES = {}


def _get_embeddings():
    global _EMBEDDINGS_SINGLETON
    if _EMBEDDINGS_SINGLETON is None:
        _EMBEDDINGS_SINGLETON = FastEmbedEmbeddings()
    return _EMBEDDINGS_SINGLETON


def _sanitize_collection_name(workspace_id: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "_", str(workspace_id or "default")).strip("_")
    if len(cleaned) < 3:
        cleaned = "default"
    return f"dbsense_{cleaned[:48]}"


class RAGKnowledgeAgent:
    """
    Builds and manages a workspace-isolated knowledge base using ChromaDB.
    """

    def __init__(self, persist_directory="./chroma_db", workspace_id="default"):
        self.persist_directory = os.path.abspath(persist_directory)
        self.workspace_id = workspace_id or "default"
        self.collection_name = _sanitize_collection_name(self.workspace_id)
        self.embeddings = _get_embeddings()

        cache_key = (self.persist_directory, self.collection_name)
        if cache_key not in _VECTOR_STORES:
            _VECTOR_STORES[cache_key] = Chroma(
                collection_name=self.collection_name,
                embedding_function=self.embeddings,
                persist_directory=self.persist_directory,
            )
        self.vector_store = _VECTOR_STORES[cache_key]
        self.chunks = []

    def chunk_schema_metadata(self, schema_data, relationship_metadata=None, quality_report=None):
        """
        Build rich schema, relationship, sample distribution, and quality chunks.
        """
        self.chunks = []
        tables = schema_data.get("tables", {})
        if isinstance(tables, list):
            tables = {t["name"]: t for t in tables}

        quality_tables = (quality_report or {}).get("tables", {})
        anomalies = (quality_report or {}).get("anomalies", [])

        for table_name, table in tables.items():
            cols = table.get("columns", [])
            col_details = []
            for col in cols:
                c_name = col.get("name")
                c_type = col.get("type", "UNKNOWN")
                nullable = "NULL" if col.get("nullable", True) else "NOT NULL"
                col_details.append(f"{c_name} ({c_type}, {nullable})")

            pk = table.get("primary_key") or "None"
            row_count = table.get("row_count", table.get("records", 0))
            q_info = quality_tables.get(table_name, {})

            schema_text = (
                f"Table '{table_name}' has {row_count} rows, Primary Key: {pk}. "
                f"Columns: {', '.join(col_details)}."
            )
            if q_info:
                schema_text += (
                    f" Quality Score: {q_info.get('score', 100)}%, "
                    f"Missing: {q_info.get('missing_pct', 0)}%, "
                    f"Duplicates: {q_info.get('duplicates', 0)}."
                )

            self.chunks.append(Document(
                page_content=schema_text,
                metadata={
                    "table": table_name,
                    "kind": "schema",
                    "category": "SCHEMA",
                    "id": f"schema-{table_name}",
                },
            ))

            # Sample rows / distribution chunk
            sample_rows = table.get("sample_rows") or table.get("sampleRows") or []
            if sample_rows:
                sample_preview = sample_rows[:5]
                self.chunks.append(Document(
                    page_content=f"Sample values for table '{table_name}': {sample_preview}",
                    metadata={
                        "table": table_name,
                        "kind": "sample_data",
                        "category": "DATA",
                        "id": f"sample-{table_name}",
                    },
                ))

            # Explicit FKs
            for foreign_key in table.get("foreign_keys", []):
                self.chunks.append(Document(
                    page_content=(
                        f"Explicit FK: {table_name}.{foreign_key.get('column')} references "
                        f"{foreign_key.get('references_table')}.{foreign_key.get('references_column')}."
                    ),
                    metadata={
                        "table": table_name,
                        "kind": "relationship",
                        "category": "RELATIONSHIP",
                        "id": f"fk-{table_name}-{foreign_key.get('column')}",
                    },
                ))

        # Inferred relationships from RelationshipAgent
        for rel in (relationship_metadata or {}).get("relationships", []):
            rel_id = f"rel-{rel.get('from_table')}-{rel.get('from_column')}-{rel.get('to_table')}"
            self.chunks.append(Document(
                page_content=(
                    f"Relationship ({rel.get('cardinality', 'many-to-one')}, confidence {rel.get('confidence', 0.8)}): "
                    f"{rel.get('from_table')}.{rel.get('from_column')} -> {rel.get('to_table')}.{rel.get('to_column')}."
                ),
                metadata={
                    "table": str(rel.get("from_table", "")),
                    "kind": "relationship",
                    "category": "RELATIONSHIP",
                    "id": rel_id,
                },
            ))

        # Quality anomalies chunk (grouped per table)
        if anomalies:
            by_table = {}
            for a in anomalies:
                t = a.get("tableName") or a.get("table") or "Dataset"
                by_table.setdefault(t, []).append(a.get("description") or a.get("issueType") or "Anomaly")
            for t, desc_list in by_table.items():
                self.chunks.append(Document(
                    page_content=f"Data quality anomalies in '{t}': " + "; ".join(desc_list[:8]),
                    metadata={
                        "table": t,
                        "kind": "quality",
                        "category": "QUALITY",
                        "id": f"quality-{t}",
                    },
                ))

        return self.chunks

    def generate_embeddings(self, chunks):
        return chunks

    def reset_workspace_collection(self):
        """Delete existing documents in this workspace's collection so stale schemas never leak."""
        try:
            existing = self.vector_store.get()
            ids = existing.get("ids") or []
            if ids:
                self.vector_store.delete(ids=ids)
        except Exception as e:
            print(f"Chroma reset warning for {self.collection_name}: {e}")

    def index_in_chromadb(self, chunks):
        self.reset_workspace_collection()
        if chunks:
            ids = [c.metadata.get("id") or f"chunk-{i}" for i, c in enumerate(chunks)]
            # Ensure unique IDs in batch
            seen = set()
            dedup_docs = []
            dedup_ids = []
            for doc, cid in zip(chunks, ids):
                if cid not in seen:
                    seen.add(cid)
                    dedup_docs.append(doc)
                    dedup_ids.append(cid)
            self.vector_store.add_documents(dedup_docs, ids=dedup_ids)
        return self.export_chunks_for_ui()

    def export_chunks_for_ui(self):
        return [
            {
                "id": doc.metadata.get("id", f"chunk-{i}"),
                "title": f"{doc.metadata.get('table', 'Schema')} — {doc.metadata.get('kind', 'info')}",
                "category": doc.metadata.get("category", "SCHEMA"),
                "content": doc.page_content,
                "metadata": doc.metadata,
                "tokens": max(1, len(doc.page_content.split())),
            }
            for i, doc in enumerate(self.chunks)
        ]

    def retrieve_similar_chunks(self, query, top_k=5):
        docs = self.vector_store.similarity_search(query, k=top_k)
        return [{"content": d.page_content, "metadata": d.metadata} for d in docs]

    def query_knowledge_base(self, query: str, top_k: int = 5):
        """
        Perform semantic similarity search against this workspace's ChromaDB collection.
        """
        try:
            start = time.time()
            docs = self.vector_store.similarity_search(query, k=top_k)
            latency_ms = round((time.time() - start) * 1000, 2)
            if not docs:
                return [], latency_ms
            formatted = [
                {
                    "id": doc.metadata.get("id", f"vec-{i}"),
                    "title": f"{doc.metadata.get('table', 'Schema')} — {doc.metadata.get('kind', 'info')}",
                    "content": doc.page_content,
                    "metadata": doc.metadata,
                    "category": doc.metadata.get("category", "SCHEMA"),
                    "tokens": max(1, len(doc.page_content.split())),
                }
                for i, doc in enumerate(docs)
            ]
            return formatted, latency_ms
        except Exception:
            return [], 0.0

    def update_knowledge_base(self, new_data, relationship_metadata=None, quality_report=None):
        chunks = self.chunk_schema_metadata(new_data, relationship_metadata, quality_report)
        return self.index_in_chromadb(chunks)

    def get_knowledge_base_stats(self):
        try:
            count = len(self.vector_store.get().get("ids", []))
        except Exception:
            count = 0
        return {
            "chunks": count,
            "backend": "chromadb",
            "collection": self.collection_name,
        }
